import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { pathId } from "../utils/request-input.js";
import { ApiError } from "../utils/api-error.js";
import { canViewStories } from "../services/story-access.js";
import { lockActiveUsers } from "../services/chat-access.js";

export async function listStories(req: Request, res: Response) {
  const viewerId = req.user!.userId;
  const stories = await prisma.story.findMany({
    where: canViewStories(viewerId),
    orderBy: { id: "desc" },
    omit: { attachmentId: true },
    include: {
      user: { select: { id: true, name: true, avatarUrl: true } },
      attachment: { select: { mimeType: true, fileName: true } },
      views: { where: { viewerId }, select: { reaction: true } }
    },
    take: 100
  });
  return res.json({ stories: stories.map(({ attachment, views, ...story }) => ({
    ...story, media: attachment ? { ...attachment, url: `/api/media/stories/${story.id}` } : null,
    viewed: views.length > 0, reaction: views[0]?.reaction ?? null
  })) });
}

const audience = { private: z.boolean(), closeOnly: z.boolean().optional().default(false) };
const details = z.object({
  content: z.string().trim().max(400), ...audience,
  isStatus: z.boolean(), attachmentId: z.uuid().optional()
}).strict().refine(({ content, attachmentId, isStatus }) => (content || attachmentId) && !(isStatus && attachmentId), "Choose text or a photo or video");

export async function createStory(req: Request, res: Response) {
  const userId = req.user!.userId;
  const body = details.parse(req.body);
  const expiresAt = new Date(Date.now() + 86400000);
  const story = await prisma.$transaction(async (tx) => {
    await lockActiveUsers(tx, [userId]);
    if (body.isStatus) {
      await tx.story.deleteMany({ where: { userId, isStatus: true } });
    } else if (await tx.story.count({ where: { userId, isStatus: false, expiresAt: { gt: new Date() } } }) >= 20) {
      throw new ApiError(409, "STORY_LIMIT", "You can have up to 20 active stories");
    }
    if (body.attachmentId) {
      const claimed = await tx.attachment.updateMany({ where: {
        id: body.attachmentId, uploaderId: userId, messageId: null, story: null, expiresAt: { gt: new Date() },
        kind: { in: ["media", "camera"] }, size: { lte: 25 * 1024 * 1024 },
        OR: [{ mimeType: { startsWith: "image/" } }, { mimeType: { startsWith: "video/" } }]
      }, data: { expiresAt } });
      if (claimed.count !== 1) throw new ApiError(409, "INVALID_ATTACHMENT", "Choose an available photo or video up to 25 MiB.");
    }
    return tx.story.create({ data: { ...body, closeOnly: !body.private && body.closeOnly, userId, expiresAt }, omit: { attachmentId: true } });
  });
  return res.status(201).json({ story });
}

export async function changeStoryPrivacy(req: Request, res: Response) {
  const settings = z.strictObject(audience).parse(req.body);
  const result = await prisma.story.updateMany({
    where: { id: pathId.parse(req.params.storyId), userId: req.user!.userId, expiresAt: { gt: new Date() } },
    data: { private: settings.private, closeOnly: !settings.private && settings.closeOnly }
  });
  if (!result.count) throw new ApiError(404, "STORY_NOT_FOUND", "Story not found");
  return res.status(204).end();
}

export async function deleteStory(req: Request, res: Response) {
  const where = { id: pathId.parse(req.params.storyId), userId: req.user!.userId };
  await prisma.$transaction(async (tx) => {
    const story = await tx.story.findFirst({ where, select: { attachmentId: true } });
    const result = await tx.story.deleteMany({ where });
    if (!result.count) throw new ApiError(404, "STORY_NOT_FOUND", "Story not found");
    if (story?.attachmentId) await tx.attachment.updateMany({ where: { id: story.attachmentId, story: null }, data: { expiresAt: new Date() } });
  });
  return res.status(204).end();
}

export async function recordStoryView(req: Request, res: Response) {
  const { reaction } = z.strictObject({ reaction: z.enum(["LIKE", "HEART", "WOW"]).nullable().optional() }).parse(req.body);
  const id = pathId.parse(req.params.storyId);
  const viewerId = req.user!.userId;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM Story WHERE id = ${id} FOR UPDATE`;
    const story = await tx.story.findFirst({ where: { id, userId: { not: viewerId }, ...canViewStories(viewerId) }, select: { id: true } });
    if (!story) throw new ApiError(404, "STORY_NOT_FOUND", "Story not found");
    await tx.storyView.upsert({ where: { storyId_viewerId: { storyId: id, viewerId } },
      create: { storyId: id, viewerId, reaction }, update: { reaction } });
  });
  return res.status(204).end();
}

export async function storyViewers(req: Request, res: Response) {
  const id = pathId.parse(req.params.storyId);
  const viewer = req.user!.userId;
  const story = await prisma.story.findFirst({ where: { id, userId: viewer, expiresAt: { gt: new Date() } }, select: { id: true } });
  if (!story) throw new ApiError(404, "STORY_NOT_FOUND", "Story not found");
  const before = pathId.optional().parse(req.query.before);
  const views = await prisma.storyView.findMany({ where: { storyId: id, viewerId: { gt: before }, viewer: {
    deletedAt: null, blockedBy: { none: { blockerId: viewer } }, blockedUsers: { none: { blockedId: viewer } }
  } }, orderBy: { viewerId: "asc" }, take: 51, select: {
    viewerId: true, seenAt: true, reaction: true, viewer: { select: { id: true, name: true, avatarUrl: true } }
  } });
  return res.json({ entries: views.slice(0, 50), before: views.length > 50 ? views[49].viewerId : null });
}
