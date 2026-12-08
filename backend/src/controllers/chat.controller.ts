import type { Request, Response } from "express";
import { z } from "zod";
import { addMemberToGroup, createGroupChat, createOrGetDirectChat, getMyChats, removeMemberFromGroup,
  updateGroupMemberRole, updateGroupRules } from "../services/chat.service.js";
import { ensureChatMember, withChatLock } from "../services/chat-access.js";
import { entityId, pathId, webUrl } from "../utils/request-input.js";
import { publishChat } from "../socket/realtime.js";

export async function listChats(req: Request, res: Response) {
  const chats = await getMyChats(req.user!.userId);
  return res.json({ chats });
}

export async function startDirectChat(req: Request, res: Response) {
  const schema = z.object({ userId: entityId });
  const { userId } = schema.parse(req.body);

  const chat = await createOrGetDirectChat(req.user!.userId, userId);
  return res.status(201).json({ chat });
}

export async function startGroupChat(req: Request, res: Response) {
  const schema = z.object({
    title: z.string().trim().min(2).max(191),
    memberIds: z.array(entityId).min(1).max(250),
    imageUrl: webUrl.optional().or(z.literal(""))
  });

  const data = schema.parse(req.body);
  const chat = await createGroupChat(req.user!.userId, data.title, data.memberIds, data.imageUrl || undefined);
  await publishChat(chat.id, [{ event: "chat_updated", payload: { chatId: chat.id } }]);

  return res.status(201).json({ chat });
}

export async function pinChat(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const schema = z.object({ isPinned: z.boolean().optional() });
  const data = schema.parse(req.body || {});

  const member = await withChatLock(chatId, async (tx) => {
    const current = await ensureChatMember(chatId, req.user!.userId, tx);
    return tx.chatMember.update({
      where: { chatId_userId: { chatId, userId: req.user!.userId } },
      data: { isPinned: data.isPinned ?? !current.isPinned }
    });
  });

  return res.json({ member });
}

export async function archiveChat(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const schema = z.object({ isArchived: z.boolean().optional() });
  const data = schema.parse(req.body || {});

  const member = await withChatLock(chatId, async (tx) => {
    const current = await ensureChatMember(chatId, req.user!.userId, tx);
    return tx.chatMember.update({
      where: { chatId_userId: { chatId, userId: req.user!.userId } },
      data: { isArchived: data.isArchived ?? !current.isArchived }
    });
  });

  return res.json({ member });
}

export async function addGroupMember(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const schema = z.object({ userId: entityId });
  const { userId } = schema.parse(req.body);

  const member = await addMemberToGroup(chatId, req.user!.userId, userId);
  await publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }]);
  return res.status(201).json({ member });
}

export async function removeGroupMember(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const userId = pathId.parse(req.params.userId);
  await removeMemberFromGroup(chatId, req.user!.userId, userId);
  await publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }], { removedUserId: userId });
  return res.json({ message: "Member removed" });
}

export async function updateGroupRulesHttp(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const rules = z.strictObject({ membersCanSend: z.boolean().optional(), membersCanInvite: z.boolean().optional(),
    membersCanPin: z.boolean().optional() }).refine((changes) => Object.keys(changes).length > 0).parse(req.body);
  const value = await updateGroupRules(chatId, req.user!.userId, rules);
  await publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }]);
  return res.json(value);
}

export async function updateGroupRoleHttp(req: Request, res: Response) {
  const chatId = pathId.parse(req.params.chatId);
  const { role } = z.strictObject({ role: z.enum(["ADMIN", "MEMBER"]) }).parse(req.body);
  await updateGroupMemberRole(chatId, req.user!.userId, pathId.parse(req.params.userId), role);
  await publishChat(chatId, [{ event: "chat_updated", payload: { chatId } }]);
  return res.status(204).end();
}
