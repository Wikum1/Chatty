import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ApiError } from "../utils/api-error.js";
import { changedMessage, loadAiMessages, type TextSelection } from "./ai-input.js";
import type { AiProviderName, aiLanguages } from "./ai-provider.js";
import { withChatLock } from "./chat-access.js";

type Proposal = {
  id: string;
  chatId: number;
  creatorId: number;
  provider: AiProviderName;
  language: keyof typeof aiLanguages;
  expiresAt: number;
  roster: string;
  fingerprint: string;
  messageIds: number[];
  approvals: Set<number>;
  request?: AbortController;
};

const lifetime = 30 * 60_000;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unavailable = () => new ApiError(404, "MEETING_UNAVAILABLE", "The meeting summary request is unavailable or expired.");
const rosterChanged = () => new ApiError(409, "MEETING_ROSTER_CHANGED", "Group membership changed. Ask everyone to review a new request.");
const missingConsent = () => new ApiError(409, "MEETING_CONSENT_REQUIRED", "Everyone in the group must approve these notes before a summary can be generated.");

async function groupRoster(tx: Prisma.TransactionClient, chatId: number, userId: number) {
  const chat = await tx.chat.findUniqueOrThrow({
    where: { id: chatId }, select: { type: true, communityId: true, members: {
      where: { user: { deletedAt: null } }, select: { userId: true, joinedAt: true }, orderBy: { userId: "asc" }, take: 21
    } }
  });
  if (!chat.members.some((member) => member.userId === userId)) throw unavailable();
  if (chat.type !== "GROUP" || chat.communityId !== null || chat.members.length < 2 || chat.members.length > 20) {
    throw new ApiError(400, "MEETING_GROUP_REQUIRED", "Use a group with 2 to 20 participants.");
  }
  return { members: chat.members.map((member) => member.userId), fingerprint: digest(chat.members) };
}

export function createMeetingConsent() {
  const proposals = new Map<string, Proposal>();
  const prune = () => {
    for (const [id, proposal] of proposals) {
      if (proposal.expiresAt > Date.now()) continue;
      proposal.request?.abort();
      proposals.delete(id);
    }
  };
  const sweep = setInterval(prune, 60_000);
  sweep.unref();

  function get(chatId: number, id: string, roster: string) {
    const proposal = proposals.get(id);
    if (!proposal || proposal.chatId !== chatId || proposal.expiresAt <= Date.now()) throw unavailable();
    if (proposal.roster !== roster) throw rosterChanged();
    return proposal;
  }

  async function currentNotes(tx: Prisma.TransactionClient, proposal: Proposal) {
    const rows = await loadAiMessages(tx, proposal.chatId, proposal.messageIds, true);
    if (digest(rows) !== proposal.fingerprint) throw changedMessage();
    return rows;
  }

  function summary(proposal: Proposal, userId: number, count: number) {
    return { id: proposal.id, creatorId: proposal.creatorId, provider: proposal.provider, language: proposal.language,
      expiresAt: new Date(proposal.expiresAt), approved: proposal.approvals.has(userId), approvedCount: proposal.approvals.size,
      requiredCount: count, messageCount: proposal.messageIds.length, generating: !!proposal.request };
  }

  return {
    propose(chatId: number, userId: number, input: { provider: AiProviderName; language: keyof typeof aiLanguages; messages: TextSelection[] }) {
      return withChatLock(chatId, async (tx) => {
        const roster = await groupRoster(tx, chatId, userId);
        const reviewed = new Map(input.messages.map((item) => [item.messageId, item.expectedText]));
        const rows = await loadAiMessages(tx, chatId, [...reviewed.keys()], true);
        if (rows.some((row) => !roster.members.includes(row.senderId))) {
          throw new ApiError(409, "MEETING_AUTHOR_UNAVAILABLE", "Choose notes written by current group members.");
        }
        if (rows.some((row) => row.content !== reviewed.get(row.id))) throw changedMessage();
        prune();
        if (proposals.size >= 500 || [...proposals.values()].filter((item) => item.chatId === chatId && item.roster === roster.fingerprint).length >= 3) {
          throw new ApiError(429, "MEETING_BUSY", "There are too many active requests. Wait for one to finish or expire.");
        }
        const proposal: Proposal = { id: randomUUID(), chatId, creatorId: userId, provider: input.provider, language: input.language,
          expiresAt: Date.now() + lifetime, roster: roster.fingerprint, fingerprint: digest(rows), messageIds: rows.map((row) => row.id),
          approvals: new Set([userId]) };
        proposals.set(proposal.id, proposal);
        return summary(proposal, userId, roster.members.length);
      });
    },

    list(chatId: number, userId: number) {
      return withChatLock(chatId, async (tx) => {
        const roster = await groupRoster(tx, chatId, userId);
        prune();
        return [...proposals.values()].filter((item) => item.chatId === chatId && item.roster === roster.fingerprint)
          .map((item) => summary(item, userId, roster.members.length));
      });
    },

    review(chatId: number, userId: number, id: string) {
      return withChatLock(chatId, async (tx) => {
        const roster = await groupRoster(tx, chatId, userId);
        const proposal = get(chatId, id, roster.fingerprint);
        const messages = (await currentNotes(tx, proposal)).map(({ id, content }) => ({ id, content }));
        return { ...summary(proposal, userId, roster.members.length), messages };
      });
    },

    decide(chatId: number, userId: number, id: string, approve: boolean) {
      return withChatLock(chatId, async (tx) => {
        const roster = await groupRoster(tx, chatId, userId);
        const proposal = get(chatId, id, roster.fingerprint);
        if (approve) {
          await currentNotes(tx, proposal);
          proposal.approvals.add(userId);
        } else {
          proposal.approvals.delete(userId);
          proposal.request?.abort();
          if (proposal.creatorId === userId) proposals.delete(id);
        }
        return summary(proposal, userId, roster.members.length);
      });
    },

    prepare(chatId: number, userId: number, id: string, provider: AiProviderName) {
      return withChatLock(chatId, async (tx) => {
        const roster = await groupRoster(tx, chatId, userId);
        const proposal = get(chatId, id, roster.fingerprint);
        if (proposal.creatorId !== userId) throw unavailable();
        if (proposal.provider !== provider) throw new ApiError(409, "AI_PROVIDER_CHANGED", "The AI provider changed. Ask everyone to review a new request.");
        if (proposal.request) throw new ApiError(409, "MEETING_BUSY", "This summary is already being generated.");
        if (roster.members.some((member) => !proposal.approvals.has(member))) throw missingConsent();
        const notes = await currentNotes(tx, proposal);
        const request = new AbortController();
        proposal.request = request;
        return { notes, language: proposal.language, request };
      });
    },

    finish(chatId: number, userId: number, id: string, request: AbortController) {
      return withChatLock(chatId, async (tx) => {
        const roster = await groupRoster(tx, chatId, userId);
        const proposal = get(chatId, id, roster.fingerprint);
        if (proposal.request !== request || request.signal.aborted ||
          roster.members.some((member) => !proposal.approvals.has(member))) throw missingConsent();
        await currentNotes(tx, proposal);
        proposals.delete(id);
      });
    },

    release(chatId: number, id: string, request: AbortController) {
      const proposal = proposals.get(id);
      if (proposal?.chatId === chatId && proposal.request === request) delete proposal.request;
    }
  };
}
