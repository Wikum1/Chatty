import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../prisma.js";
import { pathId } from "../utils/request-input.js";
import { ApiError } from "../utils/api-error.js";

export async function listStories(req: Request, res: Response) {
  const viewerId = req.user!.userId;
  const stories = await prisma.story.findMany({
    where: {
      expiresAt: { gt: new Date() },
      OR: [
        { userId: viewerId },
        {
          private: false,
          user: {
            chatMembers: { some: { chat: { members: { some: { userId: viewerId } } } } },
            blockedBy: { none: { blockerId: viewerId } },
            blockedUsers: { none: { blockedId: viewerId } }
          }
        }
      ]
    },
    orderBy: { id: "desc" },
    include: { user: { select: { id: true, name: true, avatarUrl: true } } },
    take: 100
  });
  return res.json({ stories });
}

const details = z.object({
  content: z.string().trim().min(1).max(400),
  private: z.boolean(),
  isStatus: z.boolean()
}).strict();

export async function createStory(req: Request, res: Response) {
  const userId = req.user!.userId;
  const body = details.parse(req.body);
  const expiresAt = new Date(Date.now() + 86400000);
  const story = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
    if (body.isStatus) {
      await tx.story.deleteMany({ where: { userId, isStatus: true } });
    } else if (await tx.story.count({ where: { userId, isStatus: false, expiresAt: { gt: new Date() } } }) >= 20) {
      throw new ApiError(409, "STORY_LIMIT", "You can have up to 20 active stories");
    }
    return tx.story.create({ data: { ...body, userId, expiresAt } });
  });
  return res.status(201).json({ story });
}

export async function changeStoryPrivacy(req: Request, res: Response) {
  const { private: hidden } = details.pick({ private: true }).parse(req.body);
  const result = await prisma.story.updateMany({
    where: { id: pathId.parse(req.params.storyId), userId: req.user!.userId, expiresAt: { gt: new Date() } },
    data: { private: hidden }
  });
  if (!result.count) throw new ApiError(404, "STORY_NOT_FOUND", "Story not found");
  return res.status(204).end();
}

export async function deleteStory(req: Request, res: Response) {
  const result = await prisma.story.deleteMany({
    where: { id: pathId.parse(req.params.storyId), userId: req.user!.userId }
  });
  if (!result.count) throw new ApiError(404, "STORY_NOT_FOUND", "Story not found");
  return res.status(204).end();
}
