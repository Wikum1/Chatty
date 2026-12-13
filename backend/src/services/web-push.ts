import { createECDH, createHash, ECDH } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PushSubscription } from "@prisma/client";
import webPush from "web-push";
import { prisma } from "../prisma.js";

export const hashPushValue = (value: string) => createHash("sha256").update(value).digest("hex");
type PushConfiguration = { subject: string; publicKey: string; privateKey: string; keyHash: string };
type PushTarget = { endpoint: string; keys: { p256dh: string; auth: string } };
type PushTransport = (target: PushTarget, payload: string, options: webPush.RequestOptions) => Promise<unknown>;
type Notification = { chatId: number; actorId: number; title: string; expires: number } & (
  { kind: "message"; messageId: number; excerpt?: string } | { kind: "call"; callId: string; recipients: number[] }
);
type PushAttempt = { target: PushSubscription; retries: number; at: number };
const transportErrors = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "ENETUNREACH", "EHOSTUNREACH"]);
const pageSize = 120;
const concurrency = 6;

function canonicalKey(value: string, length: number) {
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length && bytes.toString("base64url") === value ? bytes : undefined;
}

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

export function validateVapid(env: NodeJS.ProcessEnv) {
  const subject = env.CHATTY_VAPID_SUBJECT?.trim() ?? "";
  const publicKey = env.CHATTY_VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = env.CHATTY_VAPID_PRIVATE_KEY?.trim() ?? "";
  if (!subject && !publicKey && !privateKey) return null;
  try {
    const contact = new URL(subject);
    if (!["mailto:", "https:"].includes(contact.protocol) || contact.username || contact.password ||
      (contact.protocol === "mailto:" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact.pathname))) throw Error();
    const privateBytes = canonicalKey(privateKey, 32);
    const publicBytes = canonicalKey(publicKey, 65);
    if (!privateBytes || !publicBytes) throw Error();
    const curve = createECDH("prime256v1");
    curve.setPrivateKey(privateBytes);
    if (!curve.getPublicKey().equals(publicBytes)) throw Error();
    return { subject, publicKey, privateKey, keyHash: hashPushValue(publicKey) };
  } catch {
    throw new Error("Web Push requires a valid contact subject and matching P-256 VAPID keys.");
  }
}

let configuration: PushConfiguration | null | undefined;
export function pushConfiguration() {
  if (configuration !== undefined) return configuration;
  try { configuration = validateVapid(process.env); }
  catch { configuration = null; console.error("Chatty Web Push configuration is invalid."); }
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

export function createPushDelivery(config: PushConfiguration, transmit: PushTransport = webPush.sendNotification, wait = delay) {
  async function send({ target, retries }: PushAttempt, notification: Notification) {
    let deadline = Math.min(notification.expires, target.sessionExpires.getTime());
    if (deadline - Date.now() < 1000 || !browserPushEndpoint(target.endpoint)) return;
    const [active, revoked] = await Promise.all([
      prisma.pushSubscription.findFirst({ where: { id: target.id, updatedAt: target.updatedAt, sessionHash: target.sessionHash,
        endpointHash: target.endpointHash, [notification.kind === "message" ? "messages" : "calls"]: true,
        user: { sessionVersion: target.sessionVersion, deletedAt: null, suspendedAt: null,
          chatMembers: { some: { chatId: notification.chatId, isMuted: false } },
          blockedBy: { none: { blockerId: notification.actorId } }, blockedUsers: { none: { blockedId: notification.actorId } } }
      }, select: { id: true } }),
      prisma.revokedSession.findUnique({ where: { tokenHash: target.sessionHash }, select: { tokenHash: true } })
    ]);
    if (!active || revoked) return;
    let excerpt = notification.kind === "message" ? notification.excerpt : undefined;
    if (retries && notification.kind === "message") {
      const current = await prisma.message.findFirst({ where: visiblePushMessage(notification.chatId, notification.messageId), select: pushContent });
      if (!current) return;
      deadline = Math.min(deadline, current.expiresAt?.getTime() ?? Infinity);
      excerpt = messagePreview(current);
    }
    const remaining = deadline - Date.now();
    if (remaining < 1000) return;
    const generic = notification.kind === "call" ? "Open Chatty to answer." : "Open Chatty to read your message.";
    const preview = target.previews ? excerpt : undefined;
    const payload = JSON.stringify({ kind: notification.kind, subscription: target.id, chatId: notification.chatId,
      title: notification.title, body: preview ?? generic, expires: notification.expires, ...(preview && { preview: true }),
      ...(notification.kind === "message" ? { messageId: notification.messageId } : { callId: notification.callId }) });
    try {
      await transmit({ endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } }, payload, {
        vapidDetails: { subject: config.subject, publicKey: config.publicKey, privateKey: config.privateKey },
        TTL: Math.min(Math.floor(remaining / 1000), notification.kind === "call" ? 30 : 120), timeout: Math.min(5000, remaining),
        urgency: notification.kind === "call" ? "high" : "normal",
        topic: hashPushValue(notification.kind + ":" + (notification.kind === "call" ? notification.callId : notification.messageId)).slice(0, 32)
      });
    } catch (error) {
      const failure = error as { statusCode?: unknown; code?: unknown; message?: unknown; headers?: unknown } | null;
      const status = failure?.statusCode;
      if (status === 404 || status === 410) {
        await prisma.pushSubscription.deleteMany({
          where: { id: target.id, endpointHash: target.endpointHash, sessionHash: target.sessionHash, updatedAt: target.updatedAt }
        });
        return;
      }
      const transient = typeof status === "number" ? status === 408 || status === 429 || (status >= 500 && status < 600) :
        typeof failure?.code === "string" && transportErrors.has(failure.code) || failure?.message === "Socket timeout";
      if (transient && failure && retries < 2) {
        const now = Date.now();
        const backoff = 500 * 2 ** retries + Math.floor(Math.random() * 125);
        const at = now + Math.max(backoff, retryAfter(failure, now));
        if (at + 1000 <= deadline) return at;
      }
      throw error;
    }
  }

  async function dispatch(notification: Notification) {
    const { chatId, actorId, kind } = notification;
    const recipients = kind === "call" ? notification.recipients : undefined;
    const retries: PushAttempt[] = [];
    let failed = 0;
    let finished = false;
    let after: string | undefined;
    const hasTime = () => notification.expires - Date.now() >= 1000;

    async function deliver(batch: PushAttempt[]) {
      const results = await Promise.allSettled(batch.map(async (attempt) => {
        const at = await send(attempt, notification);
        if (at !== undefined) retries.push({ target: attempt.target, retries: attempt.retries + 1, at });
      }));
      failed += results.filter((result) => result.status === "rejected").length;
    }

    // Use a stable ID boundary even if the last row in a page has since been deleted.
    while (hasTime()) {
      const targets: PushSubscription[] = await prisma.pushSubscription.findMany({
        where: { id: after ? { gt: after } : undefined, vapidKeyHash: config.keyHash, sessionExpires: { gt: new Date() },
          [kind === "message" ? "messages" : "calls"]: true, userId: { not: actorId, ...(recipients && { in: recipients }) },
          user: { deletedAt: null, suspendedAt: null, chatMembers: { some: { chatId, isMuted: false } },
            blockedBy: { none: { blockerId: actorId } }, blockedUsers: { none: { blockedId: actorId } } } },
        orderBy: { id: "asc" }, take: pageSize
      });
      let start = 0;
      for (; start < targets.length && hasTime(); start += concurrency) {
        await deliver(targets.slice(start, start + concurrency).map((target) => ({ target, retries: 0, at: 0 })));
      }
      if (start < targets.length) break;
      if (targets.length < pageSize) { finished = true; break; }
      after = targets[targets.length - 1].id;
    }

    // Retry after the first pass so a slow relay does not delay other devices' first attempts.
    while (retries.length && hasTime()) {
      retries.sort((a, b) => a.at - b.at);
      const pause = retries[0].at - Date.now();
      if (pause > 0) await wait(pause);
      if (!hasTime()) break;
      const now = Date.now();
      const ready = retries.slice(0, concurrency).filter(({ at }) => at <= now).length;
      if (ready) await deliver(retries.splice(0, ready));
    }

    if (failed || !finished || retries.length) {
      console.warn("Chatty Web Push delivery incomplete", { kind, failed, expiredBeforeCompletion: !finished || retries.length > 0 });
    }
  }

  return {
    async message(chatId: number, messageId: number) {
      const row = await prisma.message.findFirst({
        where: visiblePushMessage(chatId, messageId),
        select: { ...pushContent, senderId: true, createdAt: true }
      });
      if (!row) return;
      const expires = Math.min(row.expiresAt?.getTime() ?? Infinity, row.createdAt.getTime() + 120_000);
      return dispatch({ kind: "message", title: "New Chatty message", actorId: row.senderId, chatId, messageId, expires,
        excerpt: messagePreview(row) });
    },
    call(chatId: number, callerId: number, recipients: number[], callId: string, expires: number, group = false) {
      return dispatch({ kind: "call", title: group ? "Incoming Chatty group call" : "Incoming Chatty call",
        actorId: callerId, chatId, callId, recipients, expires });
    }
  };
}

function visiblePushMessage(chatId: number, id: number) {
  return { id, chatId, deletedForEveryone: false, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] };
}

type Delivery = ReturnType<typeof createPushDelivery>;
let service: Delivery | undefined;
let running = 0;
let rejectedAtCapacity = 0;
const waiting: ((service: Delivery) => Promise<void | undefined>)[] = [];

export function queuePush(task: (service: Delivery) => Promise<void | undefined>) {
  const config = pushConfiguration();
  if (!config) return false;
  if (waiting.length >= 70) {
    if (rejectedAtCapacity++ === 0) console.warn("Chatty Web Push queue is full. New deliveries are being dropped.");
    return false;
  }
  service ??= createPushDelivery(config);
  waiting.push(task);
  drain();
  return true;
}

function drain() {
  if (!service || running >= 3) return;
  const task = waiting.shift();
  if (!task) {
    if (rejectedAtCapacity) {
      console.warn("Chatty Web Push queue drained", { rejectedAtCapacity });
      rejectedAtCapacity = 0;
    }
    return;
  }
  running++;
  void Promise.resolve().then(() => task(service!)).catch(() => { console.error("Chatty Web Push delivery was skipped."); }).finally(() => {
    running--;
    drain();
  });
}
