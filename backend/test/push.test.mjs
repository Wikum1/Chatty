import { fixtureHeaders, fixtureJson, fixtureSocket } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import webPush from "web-push";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
const vapid = webPush.generateVAPIDKeys();
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CHATTY_AI_PROVIDER = "";
process.env.CHATTY_VAPID_SUBJECT = "mailto:push@fixture.test";
process.env.CHATTY_VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.CHATTY_VAPID_PRIVATE_KEY = vapid.privateKey;

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const {
  browserPushEndpoint,
  browserPushKeys,
  createPushDelivery,
  enqueueCallPush,
  hashPushValue,
  pushConfiguration,
  validateVapid
} = await import("../dist/services/web-push.js");
const { claimPushJobs, runPushJob } = await import("../dist/services/push-job-queue.js");

async function drain(processor) {
  while (true) {
    const jobs = await claimPushJobs(6);
    if (!jobs.length) return;
    await Promise.all(jobs.map((job) => runPushJob(job, processor)));
  }
}

const event = (target, name) => once(target, name, { signal: AbortSignal.timeout(9000) });

function makeClientKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url")
  };
}

test("Web Push validates VAPID/endpoints, enforces isolation and rotation, and delivers privacy-preserving alerts", { timeout: 60_000 }, async (t) => {
  t.mock.method(webPush, "sendNotification", async () => {});

  // 1. VAPID & browser endpoint/key validation
  assert.equal(validateVapid({}), null);
  assert.throws(() => validateVapid({ CHATTY_VAPID_SUBJECT: "mailto:push@fixture.test", CHATTY_VAPID_PUBLIC_KEY: vapid.publicKey }));
  assert.throws(() => validateVapid({
    CHATTY_VAPID_SUBJECT: "http://insecure.example",
    CHATTY_VAPID_PUBLIC_KEY: vapid.publicKey,
    CHATTY_VAPID_PRIVATE_KEY: vapid.privateKey
  }));
  const other = webPush.generateVAPIDKeys();
  assert.throws(() => validateVapid({
    CHATTY_VAPID_SUBJECT: "mailto:push@fixture.test",
    CHATTY_VAPID_PUBLIC_KEY: other.publicKey,
    CHATTY_VAPID_PRIVATE_KEY: vapid.privateKey
  }));
  const validHttps = validateVapid({
    CHATTY_VAPID_SUBJECT: "https://chatty.example/contact",
    CHATTY_VAPID_PUBLIC_KEY: vapid.publicKey,
    CHATTY_VAPID_PRIVATE_KEY: vapid.privateKey
  });
  assert.equal(validHttps.publicKey, vapid.publicKey);
  assert.equal(validHttps.keyHash, hashPushValue(vapid.publicKey));

  assert.ok(browserPushEndpoint("https://fcm.googleapis.com/fcm/send/abc-123:xyz"));
  assert.ok(browserPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/token.123"));
  assert.ok(browserPushEndpoint("https://web.push.apple.com/QAbc123"));
  assert.ok(browserPushEndpoint("https://wns2-bn2p.notify.windows.com/w/?token=abc"));
  assert.equal(browserPushEndpoint("http://fcm.googleapis.com/fcm/send/abc"), undefined);
  assert.equal(browserPushEndpoint("https://evil.example/fcm/send/abc"), undefined);
  assert.equal(browserPushEndpoint("https://fcm.googleapis.com:8443/fcm/send/abc"), undefined);

  const clientKeys = makeClientKeys();
  assert.equal(browserPushKeys(clientKeys.p256dh, clientKeys.auth), true);
  assert.equal(browserPushKeys(Buffer.alloc(65, 4).toString("base64url"), clientKeys.auth), false);
  assert.equal(browserPushKeys(clientKeys.p256dh, randomBytes(15).toString("base64url")), false);

  // 2. Server + REST subscription management, isolation, rotation, and limits
  const server = createServer(app);
  const hub = initSocket(server);
  const sockets = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await hub.drainCalls();
    await hub.close();
    await hub.drainPresence();
    await prisma.$disconnect();
  });
  const listening = event(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  const base = "http://127.0.0.1:" + server.address().port;

  async function api(path, actor, { body, status = 200, method = body ? "POST" : "GET" } = {}) {
    const response = await fetch(base + "/api" + path, {
      method,
      signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/json", ...fixtureHeaders(actor?.token) },
      body: body && JSON.stringify(body)
    });
    const data = response.status === 204 ? null : await fixtureJson(response);
    assert.equal(response.status, status, method + " " + path + " " + (data?.code ?? ""));
    return data;
  }

  async function account(name) {
    const credentials = { email: randomUUID() + "@fixture.test", password: randomUUID() };
    return { ...await api("/auth/register", null, { body: { name, ...credentials }, status: 201 }), credentials };
  }

  async function socketFor(actor) {
    const socket = connect(base, { ...fixtureSocket(actor.token), autoConnect: false, forceNew: true, reconnection: false });
    sockets.push(socket);
    const ready = event(socket, "connect");
    socket.connect();
    await ready;
    return socket;
  }

  const alice = await account("Push Alice");
  const bob = await account("Push Bob");
  const carol = await account("Push Carol");
  const aliceSecond = await api("/auth/login", null, { body: alice.credentials });

  await api("/push/config", null, { status: 401 });
  assert.deepEqual(await api("/push/config", alice), { publicKey: vapid.publicKey });

  const endpoint1 = "https://fcm.googleapis.com/fcm/send/" + randomUUID();
  await api("/push/subscriptions", alice, {
    body: { endpoint: "https://evil.example/push", keys: clientKeys, preferences: { messages: true, calls: true, previews: false } },
    status: 400
  });

  const created = await api("/push/subscriptions", alice, {
    body: { endpoint: endpoint1, keys: clientKeys, preferences: { messages: true, calls: true, previews: false } },
    status: 201
  });
  assert.equal(created.subscription.previews, false);
  assert.equal(created.subscription.endpointHash, hashPushValue(endpoint1));

  // Per-account and per-session isolation
  await api("/push/subscriptions", bob, {
    body: { endpoint: endpoint1, keys: makeClientKeys(), preferences: { messages: true, calls: true, previews: false } },
    status: 409
  });
  assert.equal((await api("/push/subscriptions", aliceSecond)).subscriptions.length, 0);
  await api("/push/subscriptions/" + created.subscription.id, aliceSecond, {
    method: "PATCH", body: { messages: true, calls: true, previews: true }, status: 404
  });
  await api("/push/subscriptions/" + created.subscription.id, bob, { method: "DELETE", status: 404 });

  // Fill Alice's remaining 7 device slots via second session, then verify 9th hits limit
  const extraIds = [];
  for (let i = 0; i < 7; i++) {
    const extra = await api("/push/subscriptions", aliceSecond, {
      body: { endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(), keys: makeClientKeys(),
        preferences: { messages: true, calls: false, previews: false } },
      status: 201
    });
    extraIds.push(extra.subscription.id);
  }
  await api("/push/subscriptions", alice, {
    body: { endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(), keys: makeClientKeys(),
      preferences: { messages: true, calls: true, previews: false } },
    status: 409
  });

  // Endpoint rotation with replaceId succeeds even at the 8-device limit and preserves subscription ID
  const rotatedEndpoint = "https://fcm.googleapis.com/fcm/send/" + randomUUID();
  const rotated = await api("/push/subscriptions", alice, {
    body: { endpoint: rotatedEndpoint, keys: makeClientKeys(),
      preferences: { messages: true, calls: true, previews: false }, replaceId: created.subscription.id },
    status: 201
  });
  assert.equal(rotated.subscription.id, created.subscription.id);
  assert.equal(rotated.subscription.endpointHash, hashPushValue(rotatedEndpoint));

  // Clean up extra devices so Alice has only her primary device and Bob gets one
  for (const id of extraIds) await api("/push/subscriptions/" + id, aliceSecond, { method: "DELETE", status: 204 });
  const bobSub = await api("/push/subscriptions", bob, {
    body: { endpoint: "https://updates.push.services.mozilla.com/wpush/v2/" + randomUUID(), keys: makeClientKeys(),
      preferences: { messages: true, calls: true, previews: false } },
    status: 201
  });

  // 3. Privacy-preserving delivery, preferences, mute/block, and 410 cleanup
  const delivered = [];
  const delivery = createPushDelivery(pushConfiguration(), async (target, payload, options) => {
    delivered.push({ endpoint: target.endpoint, payload: JSON.parse(payload), options });
  }, () => true);
  async function invite(chatId, callerId, recipients, callId, group = false, processor = delivery) {
    await enqueueCallPush(chatId, callerId, recipients, callId, Date.now() + 30_000, group);
    await drain(processor);
  }

  const { chat } = await api("/chats/direct", alice, { body: { userId: bob.user.id }, status: 201 });
  const secretText = "Confidential meeting code 9481";
  await api("/messages", bob, { body: { chatId: chat.id, content: secretText }, status: 201 });
  await drain(delivery);

  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].endpoint, rotatedEndpoint);
  assert.equal(delivered[0].payload.title, "New Chatty message");
  assert.equal(delivered[0].payload.body, "Open Chatty to read your message.");
  assert.equal(JSON.stringify(delivered[0].payload).includes(secretText), false);
  assert.equal(JSON.stringify(delivered[0].payload).includes("Push Bob"), false);

  // Opt into previews: plain text includes excerpt, disappearing/structured messages still omit text
  await api("/push/subscriptions/" + created.subscription.id, alice, {
    method: "PATCH", body: { messages: true, calls: true, previews: true }
  });
  delivered.length = 0;
  await drain(delivery);
  assert.equal(delivered.length, 0, "A delivered message cannot be enqueued again by preference changes");
  await api("/messages", bob, { body: { chatId: chat.id, content: secretText }, status: 201 });
  await drain(delivery);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].payload.body, secretText);

  await api("/chats/" + chat.id + "/expiration", bob, { method: "PATCH", body: { seconds: 3600 } });
  await api("/messages", bob, { body: { chatId: chat.id, content: "Ephemeral secret" }, status: 201 });
  delivered.length = 0;
  await drain(delivery);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].payload.body, "Open Chatty to read your message.");
  await api("/chats/" + chat.id + "/expiration", bob, { method: "PATCH", body: { seconds: null } });

  await api("/messages", bob, {
    body: { chatId: chat.id, content: JSON.stringify({ kind: "poll", question: "Secret poll", options: ["Yes", "No"] }) }, status: 201
  });
  delivered.length = 0;
  await drain(delivery);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].payload.body, "Open Chatty to read your message.");

  // Muting chat suppresses delivery
  await api("/messages", bob, { body: { chatId: chat.id, content: "Muted fixture" }, status: 201 });
  await api("/chats/" + chat.id + "/preferences", alice, { method: "PATCH", body: { isMuted: true } });
  delivered.length = 0;
  await drain(delivery);
  assert.equal(delivered.length, 0);
  await api("/chats/" + chat.id + "/preferences", alice, { method: "PATCH", body: { isMuted: false } });

  // Blocking suppresses delivery
  await api("/messages", bob, { body: { chatId: chat.id, content: "Blocked fixture" }, status: 201 });
  await api("/users/block/" + bob.user.id, alice, { method: "POST" });
  delivered.length = 0;
  await drain(delivery);
  assert.equal(delivered.length, 0);
  await api("/users/block/" + bob.user.id, alice, { method: "DELETE" });

  // Opt out of message alerts while keeping call alerts
  await api("/messages", bob, { body: { chatId: chat.id, content: "Opt-out fixture" }, status: 201 });
  await api("/push/subscriptions/" + created.subscription.id, alice, {
    method: "PATCH", body: { messages: false, calls: true, previews: true }
  });
  delivered.length = 0;
  await drain(delivery);
  assert.equal(delivered.length, 0);

  // Call alerts (direct & group) + Socket.IO integration
  const callId = randomUUID();
  delivered.length = 0;
  await invite(chat.id, bob.user.id, [alice.user.id], callId);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].payload.kind, "call");
  assert.equal(delivered[0].payload.title, "Incoming Chatty call");
  assert.equal(delivered[0].payload.body, "Open Chatty to answer.");
  assert.equal(delivered[0].options.urgency, "high");
  assert.ok(delivered[0].options.TTL <= 30);

  const { chat: group } = await api("/chats/group", bob, { body: { title: "Secret Group", memberIds: [alice.user.id, carol.user.id] }, status: 201 });
  delivered.length = 0;
  await invite(group.id, bob.user.id, [alice.user.id, carol.user.id], randomUUID(), true);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].payload.title, "Incoming Chatty group call");
  assert.equal(JSON.stringify(delivered[0].payload).includes("Secret Group"), false);

  // Socket call smoke to confirm hook wiring without errors
  const aliceSock = await socketFor(alice);
  const bobSock = await socketFor(bob);
  const incoming = event(aliceSock, "call:state");
  const bobDev = randomUUID();
  const startReply = await bobSock.timeout(8000).emitWithAck("call:start", {
    id: randomUUID(), device: bobDev, chatId: chat.id, mode: "voice"
  });
  assert.equal(startReply.ok, true, startReply.code + " " + startReply.messageText);
  await incoming;
  const ended = await bobSock.timeout(8000).emitWithAck("call:end", {
    id: startReply.call.id, device: bobDev, reason: "cancelled"
  });
  assert.equal(ended.ok, true);
  const beforeEndedCall = delivered.length;
  await drain(createPushDelivery(pushConfiguration(), async () => { delivered.push("unexpected"); }, hub.isPushInviteActive));
  assert.equal(delivered.length, beforeEndedCall, "Ended calls must not be replayed");

  // 410 Gone from push service removes stale subscription
  const goneDelivery = createPushDelivery(pushConfiguration(), async () => {
    throw Object.assign(new Error("Gone"), { statusCode: 410 });
  }, () => true);
  await invite(chat.id, bob.user.id, [alice.user.id], randomUUID(), false, goneDelivery);
  assert.equal((await api("/push/subscriptions", alice)).subscriptions.length, 0);

  // Logout removes active session's push subscription
  assert.equal((await api("/push/subscriptions", bob)).subscriptions.length, 1);
  await api("/auth/logout", bob, { body: {}, status: 204 });
  assert.equal(await prisma.pushSubscription.count({ where: { id: bobSub.subscription.id } }), 0);
});
