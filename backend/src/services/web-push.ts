import { ECDH } from "node:crypto";
import type { Message, Prisma, PushSubscription } from "@prisma/client";
import webPush from "web-push";
import { prisma } from "../prisma.js";
import { logEvent } from "../utils/logger.js";
import { canonicalKey, hashPushValue, validateVapid, type PushConfiguration } from "../config-validation.js";
import { advancePushFanout, renewPushLease, retryPushJob, startPushJobWorker,
  type ClaimedPushJob, type PushJobProcessor, type PushJobResult } from "./push-job-queue.js";

export { hashPushValue, validateVapid };
type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };
type PushTransport = (target: PushTarget, payload: string, options: webPush.RequestOptions) => Promise<unknown>;
export type CallInvite = { chatId: number; actorId: number; recipientId: number; callId: string; expiresAt: Date; groupCall: boolean };
const transportErrors = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "ENETUNREACH", "EHOSTUNREACH"]);
const pageSize = 120;

export function browserPushKeys(p256dh: string, auth: string) {
  const point = canonicalKey(p256dh, 65);
  if (point?.[0] !== 4 || !canonicalKey(auth, 16)) return false;
  try { return !!ECDH.convertKey(point, "prime256v1"); }
  catch { return false; }
}

export function browserPushEndpoint(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return undefined;
    const host = url.hostname;
    const chromium = host === "fcm.googleapis.com" && /^\/fcm\/send\/[\w:.-]+$/.test(url.pathname);
    const firefox = host === "updates.push.services.mozilla.com" && /^\/wpush\/v[12]\/[\w.-]+$/.test(url.pathname);
    const apple = (host === "web.push.apple.com" || /^[a-z0-9-]+\.push\.apple\.com$/.test(host)) && url.pathname.length > 1;
    const windows = /^[a-z0-9-]+\.notify\.windows\.com$/.test(host) && url.pathname.startsWith("/w/");
    return chromium || firefox || apple || windows ? url.href : undefined;
  } catch { return undefined; }
}

let configuration: PushConfiguration | null | undefined;
export function pushConfiguration() {
  if (configuration !== undefined) return configuration;
  try { configuration = validateVapid(process.env); }
  catch { configuration = null; logEvent("error", "push_configuration_invalid"); }
  return configuration;
}

function notificationText(content: string) {
  if (content.trimStart().startsWith("{")) return undefined;
  return Array.from(content.replace(/\s+/g, " ").trim()).slice(0, 120).join("") || undefined;
}

const pushContent = { type: true, content: true, expiresAt: true, attachmentUrl: true } as const;

function messagePreview(message: { type: string; content: string; expiresAt: Date | null; attachmentUrl: string | null }) {
  return !message.expiresAt && !message.attachmentUrl && message.type === "TEXT" ? notificationText(message.content) : undefined;
}

function retryAfter(error: { headers?: unknown }, now: number) {
  const headers = error.headers;
  if (!headers || typeof headers !== "object" || !("retry-after" in headers)) return 0;
  const value = headers["retry-after"];
  if (typeof value !== "string" || !value) return 0;
  return /^\d+$/.test(value) ? Number(value) * 1000 : Math.max(0, Date.parse(value) - now) || 0;
}

function jobKey(...parts: (string | number | boolean | null)[]) {
  return hashPushValue(JSON.stringify(parts));
}

export async function enqueueMessagePush(tx: Prisma.TransactionClient,
  message: Pick<Message, "id" | "chatId" | "senderId" | "createdAt" | "expiresAt">) {
  if (!pushConfiguration()) return;
  const expiresAt = new Date(Math.min(message.createdAt.getTime() + 120_000, message.expiresAt?.getTime() ?? Infinity));
  if (expiresAt.getTime() <= Date.now()) return;
  await tx.pushJob.createMany({ data: {
    id: jobKey("message", message.id), kind: "MESSAGE", chatId: message.chatId,
    actorId: message.senderId, messageId: message.id, expiresAt, availableAt: new Date()
  }, skipDuplicates: true });
}

export async function enqueueCallPush(chatId: number, actorId: number, recipients: number[],
  callId: string, expires: number, groupCall = false) {
  if (!pushConfiguration() || expires <= Date.now()) return;
  const targets = [...new Set(recipients)].filter((id) => id !== actorId);
  if (!targets.length) return;
  try {
    await prisma.pushJob.createMany({ data: targets.map((recipientId) => ({
      id: jobKey("call", chatId, actorId, callId, groupCall, recipientId), kind: "CALL",
      chatId, actorId, recipientId, callId, groupCall, expiresAt: new Date(expires), availableAt: new Date()
    })), skipDuplicates: true });
  } catch {
    // A live signaling call can still proceed if the database is unavailable.
    logEvent("warn", "push_enqueue_failed");
  }
}

function visiblePushMessage(job: ClaimedPushJob): Prisma.MessageWhereInput {
  return { id: job.messageId!, chatId: job.chatId, senderId: job.actorId,
    deletedForEveryone: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] };
}

const ineligible: PushJobResult = { state: "SKIPPED", failureCode: "INELIGIBLE" };

function registrationFingerprint(target: Pick<PushSubscription, "id" | "updatedAt" | "sessionHash" |
  "sessionVersion" | "endpointHash" | "vapidKeyHash" | "p256dh" | "auth">) {
  return hashPushValue(JSON.stringify([target.id, target.updatedAt, target.sessionHash, target.sessionVersion,
    target.endpointHash, target.vapidKeyHash, target.p256dh, target.auth]));
}

function eligibleSubscriptions(config: PushConfiguration, job: ClaimedPushJob): Prisma.PushSubscriptionWhereInput {
  return {
    vapidKeyHash: config.keyHash, sessionExpires: { gt: new Date() },
    [job.kind === "MESSAGE" ? "messages" : "calls"]: true,
    userId: job.recipientId ?? { not: job.actorId },
    user: {
      deletedAt: null, suspendedAt: null, chatMembers: { some: { chatId: job.chatId, isMuted: false } },
      blockedBy: { none: { blockerId: job.actorId } }, blockedUsers: { none: { blockedId: job.actorId } },
      ...(job.kind === "MESSAGE" && { receipts: { some: { messageId: job.messageId! } } })
    }
  };
}

export function createPushDelivery(config: PushConfiguration | null, transmit: PushTransport = webPush.sendNotification,
  isInviteActive: (invite: CallInvite) => boolean = () => false): PushJobProcessor {
  function liveInvite(job: ClaimedPushJob) {
    return job.callId !== null && job.recipientId !== null && isInviteActive({
      chatId: job.chatId, actorId: job.actorId, recipientId: job.recipientId,
      callId: job.callId, expiresAt: job.expiresAt, groupCall: job.groupCall
    });
  }

  async function expand(job: ClaimedPushJob, push: PushConfiguration) {
    if (job.kind === "MESSAGE" && !await prisma.message.findFirst({
      where: visiblePushMessage(job), select: { id: true }
    })) return ineligible;
    const targets = await prisma.pushSubscription.findMany({
      where: { ...eligibleSubscriptions(push, job), id: job.cursor ? { gt: job.cursor } : undefined },
      orderBy: { id: "asc" }, take: pageSize,
      select: { id: true, userId: true, updatedAt: true, sessionHash: true, sessionVersion: true,
        endpointHash: true, vapidKeyHash: true, p256dh: true, auth: true }
    });
    const deliveries: Prisma.PushJobCreateManyInput[] = targets.map((target) => ({
      id: jobKey("delivery", job.id, target.id), kind: job.kind,
      chatId: job.chatId, actorId: job.actorId, messageId: job.messageId, callId: job.callId,
      groupCall: job.groupCall, recipientId: target.userId, subscriptionId: target.id,
      subscriptionUpdatedAt: target.updatedAt, subscriptionFingerprint: registrationFingerprint(target),
      expiresAt: job.expiresAt, availableAt: new Date()
    }));
    await advancePushFanout(job, deliveries, targets.length === pageSize ? targets[targets.length - 1].id : undefined);
    return undefined;
  }

  async function deliver(job: ClaimedPushJob, push: PushConfiguration): Promise<PushJobResult> {
    if (!job.subscriptionUpdatedAt || !job.subscriptionFingerprint || job.recipientId === null) return ineligible;
    const message = job.kind === "MESSAGE" ? await prisma.message.findFirst({
      where: visiblePushMessage(job), select: pushContent
    }) : null;
    if (job.kind === "MESSAGE" && !message) return ineligible;

    // Resolve credentials and preferences from the current registration, never
    // from a job payload. Rotation or a preference update invalidates the old snapshot.
    const target = await prisma.pushSubscription.findFirst({
      where: { ...eligibleSubscriptions(push, job), id: job.subscriptionId!, updatedAt: job.subscriptionUpdatedAt },
      include: { user: { select: { sessionVersion: true } } }
    });
    if (!target || registrationFingerprint(target) !== job.subscriptionFingerprint ||
      target.sessionVersion !== target.user.sessionVersion ||
      !browserPushEndpoint(target.endpoint) || !browserPushKeys(target.p256dh, target.auth)) return ineligible;
    if (await prisma.revokedSession.findUnique({ where: { tokenHash: target.sessionHash }, select: { tokenHash: true } })) return ineligible;
    if (job.kind === "CALL" && !liveInvite(job)) return ineligible;
    const deadline = new Date(Math.min(job.expiresAt.getTime(), target.sessionExpires.getTime(), message?.expiresAt?.getTime() ?? Infinity));
    if (deadline.getTime() - Date.now() < 1000 || !await renewPushLease(job)) return { state: "SKIPPED", failureCode: "EXPIRED" };
    const remaining = deadline.getTime() - Date.now();
    if (remaining < 1000) return { state: "SKIPPED", failureCode: "EXPIRED" };
    if (job.kind === "CALL" && !liveInvite(job)) return ineligible;
    const call = job.kind === "CALL";
    const preview = !call && target.previews && message ? messagePreview(message) : undefined;
    const kind = call ? "call" : "message";
    const payload = JSON.stringify({
      kind, subscription: target.id, chatId: job.chatId,
      title: call ? job.groupCall ? "Incoming Chatty group call" : "Incoming Chatty call" : "New Chatty message",
      body: preview ?? (call ? "Open Chatty to answer." : "Open Chatty to read your message."),
      expires: job.expiresAt.getTime(), ...(preview && { preview: true }),
      ...(call ? { callId: job.callId } : { messageId: job.messageId })
    });
    try {
      await transmit({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, payload, {
        vapidDetails: { subject: push.subject, publicKey: push.publicKey, privateKey: push.privateKey },
        TTL: Math.min(Math.floor(remaining / 1000), call ? 30 : 120), timeout: Math.min(5000, remaining),
        urgency: call ? "high" : "normal",
        topic: hashPushValue(kind + ":" + (call ? job.callId : job.messageId)).slice(0, 32)
      });
      return { state: "SUCCEEDED" };
    } catch (error) {
      const failure = error as { statusCode?: unknown; code?: unknown; message?: unknown; headers?: unknown } | null;
      const status = failure?.statusCode;
      if (status === 404 || status === 410) {
        await prisma.pushSubscription.deleteMany({
          where: {
            id: target.id, endpointHash: target.endpointHash, sessionHash: target.sessionHash,
            sessionVersion: target.sessionVersion, vapidKeyHash: target.vapidKeyHash,
            p256dh: target.p256dh, auth: target.auth, updatedAt: target.updatedAt
          }
        });
        return { state: "FAILED", failureCode: "SUBSCRIPTION_GONE" };
      }
      const transient = typeof status === "number" ? status === 408 || status === 429 || (status >= 500 && status < 600) :
        typeof failure?.code === "string" && transportErrors.has(failure.code) || failure?.message === "Socket timeout";
      if (transient && failure) return retryPushJob(job, retryAfter(failure, Date.now()), deadline);
      return { state: "FAILED", failureCode: "RELAY_FAILED" };
    }
  }

  return async (job) => {
    if (!config) return { state: "SKIPPED", failureCode: "PUSH_DISABLED" };
    if (job.expiresAt.getTime() - Date.now() < 1000) return { state: "SKIPPED", failureCode: "EXPIRED" };
    if (job.kind === "MESSAGE" ? job.messageId === null : !liveInvite(job)) return ineligible;
    return job.subscriptionId === null ? expand(job, config) : deliver(job, config);
  };
}

export function startPushDelivery(isInviteActive: (invite: CallInvite) => boolean) {
  return startPushJobWorker(createPushDelivery(pushConfiguration(), webPush.sendNotification, isInviteActive));
}
