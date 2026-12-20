import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import dotenv from "dotenv";
import webPush from "web-push";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use a disposable MySQL instance");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(database.hostname));
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const vapid = webPush.generateVAPIDKeys();
Object.assign(process.env, dotenv.parse(readFileSync(new URL("../.env.example", import.meta.url))), {
  NODE_ENV: "test", DATABASE_URL: database.href, JWT_SECRET: randomBytes(48).toString("hex"),
  CHATTY_VAPID_SUBJECT: "mailto:push@fixture.test",
  CHATTY_VAPID_PUBLIC_KEY: vapid.publicKey, CHATTY_VAPID_PRIVATE_KEY: vapid.privateKey
});
const { prisma } = await import("../dist/prisma.js");
const { createMessage, writeMessage } = await import("../dist/services/message.service.js");
const { withChatLock } = await import("../dist/services/chat-access.js");
const { scheduleMessage, maintainMessages } = await import("../dist/services/scheduled-messages.service.js");
const { createPushDelivery, enqueueCallPush, enqueueMessagePush, pushConfiguration } = await import("../dist/services/web-push.js");
const { advancePushFanout, claimPushJobs, cleanupPushJobs, maxPushAttempts, renewPushLease,
  runPushJob, settlePushJob, startPushJobWorker } = await import("../dist/services/push-job-queue.js");

const config = pushConfiguration();
assert.ok(config);
test.beforeEach(async () => { await prisma.pushJob.deleteMany(); });
test.after(async () => { await prisma.$disconnect(); });

async function fixture(count) {
  const sender = await prisma.user.create({ data: { name: "Sender fixture", email: randomUUID() + "@fixture.test", password: "fixture" } });
  const recipient = await prisma.user.create({ data: { name: "Recipient fixture", email: randomUUID() + "@fixture.test", password: "fixture" } });
  const chat = await prisma.chat.create({ data: {
    type: "GROUP", createdById: sender.id, members: { create: [{ userId: sender.id }, { userId: recipient.id }] }
  } });
  const client = createECDH("prime256v1");
  client.generateKeys();
  const targets = [];
  for (let i = 0; i < count; i++) {
    targets.push({
      id: randomUUID(), userId: recipient.id, endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(),
      endpointHash: randomBytes(32).toString("hex"), sessionHash: randomBytes(32).toString("hex"),
      vapidKeyHash: config.keyHash, p256dh: client.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"), sessionVersion: recipient.sessionVersion,
      sessionExpires: new Date(Date.now() + 300_000), previews: true
    });
  }
  if (targets.length) await prisma.pushSubscription.createMany({ data: targets });
  const send = (content = "Fixture preview", clientMessageId = randomUUID()) =>
    createMessage({ chatId: chat.id, senderId: sender.id, content, clientMessageId });
  return { chat, sender, recipient, targets, send };
}

async function drain(processor) {
  for (let iteration = 0; iteration < 500; iteration++) {
    const jobs = await claimPushJobs(6);
    if (!jobs.length) return;
    await Promise.all(jobs.map((job) => runPushJob(job, processor)));
  }
  assert.fail("Fixture queue did not drain");
}

async function due(id) {
  await prisma.pushJob.update({ where: { id }, data: { availableAt: new Date(0) } });
}

async function pendingDelivery(subscriptionId) {
  return prisma.pushJob.findFirstOrThrow({ where: { subscriptionId } });
}

test("outbox deduplicates committed messages, paginates 127 devices and persists independent retries", { timeout: 60_000 }, async () => {
  const f = await fixture(127);
  const clientId = randomUUID();
  const { message } = await f.send("Fixture preview", clientId);
  assert.equal((await f.send("Fixture preview", clientId)).created, false);
  const stored = await prisma.message.findUniqueOrThrow({ where: { id: message.id } });
  await prisma.$transaction((tx) => enqueueMessagePush(tx, stored));
  assert.equal(await prisma.pushJob.count({ where: { messageId: message.id } }), 1);

  const slow = f.targets[0].id;
  const successes = new Set();
  const previews = [];
  const topics = [];
  let firstAttemptAt = 0;
  const transmit = async (_target, raw, options) => {
    const payload = JSON.parse(raw);
    assert.ok(options.TTL > 0 && options.TTL <= 120);
    if (payload.subscription === slow) {
      topics.push(options.topic);
      previews.push(payload.body);
      if (topics.length === 1) {
        firstAttemptAt = Date.now();
        throw { statusCode: 429, headers: { "retry-after": "15" } };
      }
      if (topics.length === 2) throw { code: "ECONNRESET" };
    }
    assert.equal(successes.has(payload.subscription), false);
    successes.add(payload.subscription);
  };
  let processor = createPushDelivery(config, transmit);
  await drain(processor);
  assert.equal(successes.size, 126);
  assert.equal(await prisma.pushJob.count({ where: { messageId: message.id, subscriptionId: { not: null } } }), 127);
  const persisted = JSON.stringify(await prisma.pushJob.findMany({ where: { messageId: message.id } }));
  for (const privateValue of ["Fixture preview", vapid.privateKey, f.targets[0].endpoint,
    f.targets[0].sessionHash, f.targets[0].p256dh, f.targets[0].auth]) {
    assert.ok(!persisted.includes(privateValue), "Push jobs must contain only minimal metadata");
  }
  let retry = await pendingDelivery(slow);
  assert.equal(retry.state, "PENDING");
  assert.equal(retry.attempts, 1);
  assert.ok(retry.availableAt.getTime() - firstAttemptAt >= 15_000);
  processor = createPushDelivery(config, transmit);
  await prisma.message.update({ where: { id: message.id }, data: { content: "Edited fixture" } });
  await due(retry.id);
  const nextAttempt = Date.now();
  await drain(processor);
  retry = await pendingDelivery(slow);
  assert.equal(retry.attempts, 2);
  assert.ok(retry.availableAt.getTime() - nextAttempt >= 1000);
  await due(retry.id);
  await drain(processor);
  assert.equal((await pendingDelivery(slow)).state, "SUCCEEDED");
  assert.equal(successes.size, 127);
  assert.equal(new Set(topics).size, 1);
  assert.deepEqual(previews, ["Fixture preview", "Edited fixture", "Edited fixture"]);
});

test("permanent failures, safe 404/410 cleanup, attempt limit and notification deadlines", async () => {
  const f = await fixture(5);
  const [missing, gone, forbidden, transient, rotated] = f.targets.map(({ id }) => id);
  await f.send();
  const attempted = new Map();
  const processor = createPushDelivery(config, async (_target, raw) => {
    const { subscription } = JSON.parse(raw);
    attempted.set(subscription, (attempted.get(subscription) ?? 0) + 1);
    if (subscription === missing) throw { statusCode: 404 };
    if (subscription === gone) throw { statusCode: 410 };
    if (subscription === forbidden) throw { statusCode: 403 };
    if (subscription === transient) throw { statusCode: 503 };
    // A replacement registration can share the old millisecond timestamp.
    await prisma.pushSubscription.update({ where: { id: rotated }, data: {
      auth: randomBytes(16).toString("base64url"), updatedAt: (await pendingDelivery(rotated)).subscriptionUpdatedAt
    } });
    throw { statusCode: 410 };
  });
  await drain(processor);
  for (let i = 1; i < maxPushAttempts; i++) {
    await due((await pendingDelivery(transient)).id);
    await drain(processor);
  }
  assert.equal(attempted.get(transient), maxPushAttempts);
  assert.equal((await pendingDelivery(transient)).failureCode, "RETRY_EXHAUSTED");
  for (const id of [missing, gone, forbidden, rotated]) {
    assert.equal(attempted.get(id), 1);
    assert.equal((await pendingDelivery(id)).state, "FAILED");
  }
  assert.equal(await prisma.pushSubscription.count({ where: { id: { in: [missing, gone] } } }), 0);
  assert.equal(await prisma.pushSubscription.count({ where: { id: rotated } }), 1);
  assert.equal((await pendingDelivery(forbidden)).failureCode, "RELAY_FAILED");

  const call = await fixture(1);
  const callId = randomUUID();
  await enqueueCallPush(call.chat.id, call.sender.id, [call.recipient.id], callId, Date.now() + 8000);
  let calls = 0;
  await drain(createPushDelivery(config, async () => {
    calls++;
    throw { statusCode: 429, headers: { "retry-after": "30" } };
  }, () => true));
  assert.equal(calls, 1);
  assert.equal((await pendingDelivery(call.targets[0].id)).failureCode, "EXPIRED");
  await enqueueCallPush(call.chat.id, call.sender.id, [call.recipient.id], randomUUID(), Date.now() + 30_000);
  await drain(createPushDelivery(config, async () => { calls++; }, () => false));
  assert.equal(calls, 1, "A call absent from the restarted signaling state cannot be delivered");
});

test("each delivery rechecks revocation, changed registrations, preferences and message visibility", async () => {
  const f = await fixture(4);
  const [revoked, optedOut, rotated, eligible] = f.targets;
  const { message } = await f.send();
  const attempted = [];
  const processor = createPushDelivery(config, async (_target, raw) => {
    attempted.push(JSON.parse(raw).subscription);
    throw { code: "ECONNRESET" };
  });
  const [fanout] = await claimPushJobs(1);
  await runPushJob(fanout, processor);
  await prisma.revokedSession.create({ data: { tokenHash: revoked.sessionHash, expiresAt: new Date(Date.now() + 60_000) } });
  await prisma.pushSubscription.update({ where: { id: optedOut.id }, data: { messages: false } });
  await prisma.pushSubscription.update({ where: { id: rotated.id }, data: {
    sessionHash: randomBytes(32).toString("hex"), updatedAt: (await pendingDelivery(rotated.id)).subscriptionUpdatedAt
  } });
  await drain(processor);
  assert.deepEqual(attempted, [eligible.id]);
  await prisma.message.update({ where: { id: message.id }, data: { deletedForEveryone: true } });
  await due((await pendingDelivery(eligible.id)).id);
  await drain(processor);
  assert.deepEqual(attempted, [eligible.id]);
  assert.equal(await prisma.pushJob.count({ where: { subscriptionId: { not: null }, state: "SKIPPED" } }), 4);
});

function dummyJob() {
  return { id: randomBytes(32).toString("hex"), kind: "MESSAGE", chatId: 1, actorId: 1,
    messageId: 1, availableAt: new Date(), expiresAt: new Date(Date.now() + 120_000) };
}

test("concurrent claims are exclusive; reclaimed leases fence stale workers and expire permanently", async () => {
  await prisma.pushJob.createMany({ data: Array.from({ length: 6 }, dummyJob) });
  const batches = await Promise.all([claimPushJobs(3), claimPushJobs(3)]);
  const jobs = batches.flat();
  assert.equal(jobs.length, 6);
  assert.equal(new Set(jobs.map(({ id }) => id)).size, 6);
  const old = jobs[0];
  await prisma.pushJob.update({ where: { id: old.id }, data: { leaseUntil: new Date(0) } });
  const [reclaimed] = await claimPushJobs(1);
  assert.equal(reclaimed.id, old.id);
  assert.notEqual(reclaimed.leaseToken, old.leaseToken);
  assert.equal(reclaimed.attempts, 2);
  const child = dummyJob();
  assert.equal(await renewPushLease(old), false);
  assert.equal(await settlePushJob(old, { state: "SUCCEEDED" }), false);
  assert.equal(await advancePushFanout(old, [child]), false);
  assert.equal(await prisma.pushJob.count({ where: { id: child.id } }), 0);
  assert.equal(await settlePushJob(reclaimed, { state: "SUCCEEDED" }), true);
  await prisma.pushJob.update({ where: { id: jobs[1].id }, data: { leaseUntil: new Date(0), attempts: maxPushAttempts } });
  await cleanupPushJobs();
  assert.equal((await prisma.pushJob.findUniqueOrThrow({ where: { id: jobs[1].id } })).failureCode, "LEASE_EXHAUSTED");
  await prisma.pushJob.update({ where: { id: old.id }, data: { finishedAt: new Date(Date.now() - 25 * 3600000) } });
  await cleanupPushJobs();
  assert.equal(await prisma.pushJob.count({ where: { id: old.id } }), 0);
  assert.equal(await prisma.pushJob.count({ where: { id: jobs[1].id } }), 1);
});

async function until(check) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail("Timed out waiting for fixture worker");
}

test("shutdown drains only claimed work and a new worker recovers the outstanding jobs", async (t) => {
  await prisma.pushJob.createMany({ data: Array.from({ length: 4 }, dummyJob) });
  const gate = Promise.withResolvers();
  let started = 0;
  const stop = startPushJobWorker(async () => {
    started++;
    await gate.promise;
    return { state: "SUCCEEDED" };
  }, { concurrency: 2, pollMs: 10 });
  t.after(async () => { gate.resolve(); await stop(); });
  await until(() => started === 2);
  const stopping = stop();
  await delay(30);
  assert.equal(started, 2);
  gate.resolve();
  await stopping;
  assert.equal(await prisma.pushJob.count({ where: { state: "SUCCEEDED" } }), 2);
  assert.equal(await prisma.pushJob.count({ where: { state: "PENDING" } }), 2);
  const stopRestarted = startPushJobWorker(async () => ({ state: "SUCCEEDED" }), { concurrency: 2, pollMs: 10 });
  t.after(stopRestarted);
  await until(async () => await prisma.pushJob.count({ where: { state: "SUCCEEDED" } }) === 4);
  await stopRestarted();
  assert.equal(await prisma.pushJob.count({ where: { attempts: 1 } }), 4);
});

test("scheduled delivery and transactional push enqueue survive retries without duplicate messages", async () => {
  const f = await fixture(1);
  await assert.rejects(withChatLock(f.chat.id, async (tx) => {
    await writeMessage(tx, { chatId: f.chat.id, senderId: f.sender.id, content: "Rolled back fixture", type: "TEXT" });
    throw Error("Fixture rollback");
  }), /Fixture rollback/);
  assert.equal(await prisma.message.count({ where: { chatId: f.chat.id } }), 0);
  assert.equal(await prisma.pushJob.count({ where: { chatId: f.chat.id } }), 0);
  const scheduleId = randomUUID();
  await scheduleMessage(f.chat.id, f.sender.id, scheduleId, { content: "Scheduled fixture", sendAt: new Date(Date.now() + 60_000) });
  await prisma.scheduledMessage.update({ where: { id: scheduleId }, data: { sendAt: new Date(0) } });
  await Promise.all([maintainMessages(), maintainMessages()]);
  await maintainMessages();
  assert.equal((await prisma.scheduledMessage.findUniqueOrThrow({ where: { id: scheduleId } })).state, "SENT");
  const messages = await prisma.message.findMany({ where: { chatId: f.chat.id } });
  assert.equal(messages.length, 1);
  assert.equal(await prisma.pushJob.count({ where: { messageId: messages[0].id, subscriptionId: null } }), 1);
  let delivered = 0;
  await drain(createPushDelivery(config, async () => { delivered++; }));
  assert.equal(delivered, 1);
});
