import { fixtureHeaders, fixtureJson, fixtureSocket } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import jwt from "jsonwebtoken";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

const db = process.env.CHATTY_TEST_DATABASE_URL;
assert.ok(db && /^\/chatty_attachment_test_[a-z0-9_]+$/.test(new URL(db).pathname),
  "Set CHATTY_TEST_DATABASE_URL to a dedicated chatty_attachment_test_* schema");
process.env.DATABASE_URL = db;
process.env.CLIENT_URL = "https://chatty.test";
const secret = randomBytes(48).toString("hex");
process.env.JWT_SECRET = secret;

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const { requestBudget } = await import("../dist/utils/rate-limit.js");

function event(target, name, ms = 5000) {
  return once(target, name, { signal: AbortSignal.timeout(ms) });
}

test("authorization, atomic voting, rate limits, and session security", { timeout: 60000 }, async (t) => {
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
  server.listen(0, "127.0.0.1");
  await event(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { token, method = "GET", body, raw, headers, status } = {}) {
    const response = await fetch(base + "/api" + path, {
      method,
      signal: AbortSignal.timeout(10000),
      headers: {
        ...fixtureHeaders(token),
        ...((body !== undefined || raw !== undefined) && { "Content-Type": "application/json" }),
        ...headers
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
    });
    assert.equal(response.status, status ?? 200, `${method} ${path}`);
    return { data: response.status === 204 ? undefined : await fixtureJson(response), response };
  }

  async function register(name) {
    const credentials = { email: `${randomUUID()}@chatty.test`, password: randomUUID() };
    const { data } = await request("/auth/register", { method: "POST", body: { name, ...credentials }, status: 201 });
    return { ...data, credentials };
  }

  async function openSocket(token, { origin, allowed = true } = {}) {
    const socket = connect(base, {
      ...fixtureSocket(token, origin), reconnection: false, forceNew: true, autoConnect: false
    });
    sockets.push(socket);
    const ready = event(socket, allowed ? "connect" : "connect_error");
    socket.connect();
    await ready;
    return socket;
  }

  function send(socket, name, value) {
    return socket.timeout(5000).emitWithAck(name, value);
  }

  function sendRest(user, chatId, content, status = 201, type) {
    return request("/messages", { method: "POST", token: user.token, body: { chatId, content, type }, status });
  }

  function react(user, messageId, emoji, status = 201) {
    return request(`/messages/${messageId}/reactions`, { token: user.token, method: "POST", body: { emoji }, status });
  }

  const alice = await register("Group owner");
  const bob = await register("Group member");
  const outsider = await register("Outside account");
  const { data: { chat: group } } = await request("/chats/group", {
    method: "POST", token: alice.token, body: { title: "Security regression", memberIds: [bob.user.id] }, status: 201
  });
  const [aliceSocket, bobFirst, bobSecond, outsideSocket] = await Promise.all(
    [alice.token, bob.token, bob.token, outsider.token].map((token) => openSocket(token))
  );

  await t.test("REST and sockets verify membership, roles, and active subscriptions", async () => {
    await request(`/messages/${group.id}`, { status: 401 });
    await request(`/messages/${group.id}`, { token: outsider.token, status: 404 });
    assert.equal((await send(outsideSocket, "join_chat", group.id)).code, "CHAT_NOT_FOUND");
    assert.equal((await send(outsideSocket, "typing", { chatId: group.id })).code, "CHAT_NOT_FOUND");
    assert.equal((await send(outsideSocket, "send_message", { chatId: group.id, content: "Outside chat" })).code, "CHAT_NOT_FOUND");
    for (const socket of [aliceSocket, bobFirst, bobSecond]) assert.equal((await send(socket, "join_chat", group.id)).ok, true);
    const typing = event(bobFirst, "typing");
    assert.equal((await send(aliceSocket, "typing", { chatId: group.id })).ok, true);
    assert.equal((await typing)[0].userId, alice.user.id);
    await request(`/chats/${group.id}/members`, {
      method: "POST", token: bob.token, body: { userId: outsider.user.id }, status: 403
    });
    const offer = await send(aliceSocket, "call:start", { chatId: group.id, mode: "voice", id: randomUUID(), device: randomUUID() });
    assert.equal(offer.code, "DIRECT_CHAT_REQUIRED");

    const { data: { message: owned } } = await sendRest(bob, group.id, "Member's earlier message");
    const notices = [bobFirst, bobSecond].map((socket) => event(socket, "chat_removed"));
    await request(`/chats/${group.id}/members/${bob.user.id}`, { method: "DELETE", token: alice.token });
    assert.deepEqual((await Promise.all(notices)).map(([result]) => result.chatId), [group.id, group.id]);
    const activeBobSockets = await hub.in(`user:${bob.user.id}`).fetchSockets();
    assert.equal(activeBobSockets.length, 2);
    assert.equal(activeBobSockets.some((socket) => socket.rooms.has(`chat:${group.id}`)), false);
    assert.equal((await send(bobFirst, "edit_message", { messageId: owned.id, content: "After removal" })).code, "MESSAGE_NOT_FOUND");
    await request(`/messages/${owned.id}/everyone`, { method: "DELETE", token: bob.token, status: 404 });
    let deliveries = 0;
    const count = () => { deliveries++; };
    bobSecond.on("receive_message", count);
    await sendRest(alice, group.id, "Only current members");
    await delay(80);
    assert.equal(deliveries, 0);
    bobSecond.off("receive_message", count);
    await request(`/chats/${group.id}/members`, {
      token: alice.token, method: "POST", body: { userId: bob.user.id }, status: 201
    });
  });

  await t.test("structured cards, reaction permissions and atomic poll votes", async () => {
    await sendRest(alice, group.id, JSON.stringify({ kind: "poll", question: "Missing options" }), 400);
    await sendRest(alice, group.id, JSON.stringify({ kind: "event", title: "Invalid date", date: "2026-02-31" }), 400);
    await sendRest(alice, group.id, "System message from a user", 400, "SYSTEM");
    const malformed = await send(aliceSocket, "send_message", { chatId: group.id, content: JSON.stringify({ kind: "contact", name: {} }) });
    assert.equal(malformed.code, "INVALID_MESSAGE");
    const { data: { message: text } } = await sendRest(alice, group.id, '{"kind":"example","data":1}');
    assert.equal(text.content, '{"kind":"example","data":1}');
    const { data: { message: poll } } = await sendRest(alice, group.id,
      JSON.stringify({ kind: "poll", question: "Select a colour", options: ["Blue", "Green", "Red"] }));
    await react(outsider, poll.id, "poll:0", 404);
    await react(bob, poll.id, "poll:3", 400);
    await react(bob, text.id, "poll:0", 400);
    await react(bob, text.id, "arbitrary text", 400);
    const emojiBroadcast = event(aliceSocket, "message_reacted");
    await react(bob, text.id, "👩🏽‍💻");
    assert.equal((await emojiBroadcast)[0].id, text.id);
    const broadcast = event(aliceSocket, "message_reacted");
    await react(bob, poll.id, "poll:0");
    assert.equal((await broadcast)[0].id, poll.id);
    await Promise.all([0, 1, 2, 0, 1, 2].map((option) => react(bob, poll.id, `poll:${option}`)));
    const counted = await prisma.reaction.findMany({
      where: { messageId: poll.id, userId: bob.user.id, emoji: { startsWith: "poll:" } }
    });
    assert.equal(counted.length, 1);
    assert.ok(["poll:0", "poll:1", "poll:2"].includes(counted[0].emoji));
    await react(alice, poll.id, "poll:2");
    assert.equal(await prisma.reaction.count({ where: { messageId: poll.id, emoji: { startsWith: "poll:" } } }), 2);
    await request(`/messages/${poll.id}`, {
      method: "PUT", token: alice.token, body: { content: "Changed poll" }, status: 409
    });
    await request(`/messages/${poll.id}/everyone`, { method: "DELETE", token: alice.token });
    await react(bob, poll.id, "poll:0", 404);
    const historical = await prisma.message.create({
      data: { chatId: group.id, senderId: alice.user.id, content: JSON.stringify({
        kind: "poll", question: "Older poll with repeated labels", options: ["Blue", "Blue"]
      }) }
    });
    await react(bob, historical.id, "poll:1");
  });

  await t.test("direct chat blocking stops messaging and calls in both directions", async () => {
    const { data: { chat } } = await request("/chats/direct", {
      method: "POST", token: alice.token, body: { userId: bob.user.id }, status: 201
    });
    await request(`/chats/${chat.id}/members`, {
      method: "POST", token: alice.token, body: { userId: outsider.user.id }, status: 403
    });
    await request(`/chats/${chat.id}/members/${alice.user.id}`, { method: "DELETE", token: alice.token, status: 403 });
    const { data: { message } } = await sendRest(alice, chat.id, "Existing direct message");
    const legacyReply = await prisma.message.create({
      data: { chatId: group.id, senderId: alice.user.id, content: "Older reply", replyToId: message.id }
    });
    const groupHistory = await request(`/messages/${group.id}`, { token: bob.token });
    const presented = groupHistory.data.messages.find(({ id }) => id === legacyReply.id);
    assert.equal(presented.replyToId, null);
    assert.equal(presented.replyTo, null);
    const offer = { chatId: chat.id, mode: "voice", id: randomUUID(), device: randomUUID() };
    const ring = event(bobFirst, "call:state");
    assert.equal((await send(aliceSocket, "call:start", offer)).ok, true);
    assert.equal((await ring)[0].peerId, alice.user.id);
    assert.equal((await ring)[0].status, "incoming");
    const ended = event(bobFirst, "call:finished");
    await request(`/users/block/${bob.user.id}`, { method: "POST", token: alice.token });
    const [finished] = await ended;
    assert.equal(finished.chatId, chat.id);
    assert.equal(finished.outcome, "blocked");
    assert.equal((await sendRest(alice, chat.id, "Blocked", 403)).data.code, "INTERACTION_BLOCKED");
    assert.equal((await send(bobFirst, "send_message", { chatId: chat.id, content: "Blocked" })).code, "INTERACTION_BLOCKED");
    assert.equal((await send(aliceSocket, "typing", { chatId: chat.id })).code, "INTERACTION_BLOCKED");
    assert.equal((await send(bobFirst, "call:start", { ...offer, id: randomUUID() })).code, "INTERACTION_BLOCKED");
    assert.equal((await send(aliceSocket, "call:signal", { id: offer.id, device: offer.device, kind: "answer", generation: 1, sdp: "v=0" })).code, "CALL_NOT_FOUND");
    assert.equal((await send(bobFirst, "call:signal", {
      id: offer.id, device: randomUUID(), kind: "candidate", generation: 1, candidate: { candidate: "candidate:fixture" }
    })).code, "CALL_NOT_FOUND");
    await react(bob, message.id, "👍", 403);
    const old = await request(`/messages/${chat.id}`, { token: bob.token });
    assert.equal(old.data.messages.length, 1);
    await request(`/users/block/${bob.user.id}`, { method: "DELETE", token: alice.token });
    await sendRest(bob, chat.id, "Messaging restored");
  });

  await t.test("group leadership survives the last admin leaving", async () => {
    await request(`/chats/${group.id}/members/${alice.user.id}`, { method: "DELETE", token: alice.token });
    await request(`/chats/${group.id}/members`, {
      method: "POST", token: bob.token, body: { userId: outsider.user.id }, status: 201
    });
  });

  await t.test("Cookie claims, expiry and durable logout", async () => {
    const wrongAudience = jwt.sign({ userId: outsider.user.id }, secret, {
      issuer: "chatty", audience: "test-other-service", expiresIn: "1m", jwtid: randomUUID()
    });
    const wrongAlgorithm = jwt.sign({ userId: outsider.user.id }, secret, { algorithm: "HS384", expiresIn: "1m" });
    const missingExpiry = jwt.sign({ userId: outsider.user.id }, secret);
    for (const token of [wrongAudience, wrongAlgorithm, missingExpiry]) {
      assert.equal((await request("/auth/me", { token, status: 401 })).data.code, "INVALID_SESSION");
    }
    await openSocket(outsider.token, { origin: "https://another.test", allowed: false });

    const short = jwt.sign({ userId: outsider.user.id, version: 0 }, secret,
      { expiresIn: 3, issuer: "chatty", audience: "chatty-browser-session", jwtid: randomUUID() });
    await request("/auth/me", { token: short });
    const shortSocket = await openSocket(short);
    await event(shortSocket, "disconnect");
    await request("/auth/me", { token: short, status: 401 });

    const loggedIn = await request("/auth/login", { method: "POST", body: outsider.credentials });
    assert.equal(loggedIn.data.user.id, outsider.user.id);
    const tabTwo = await openSocket(outsider.token);
    const disconnected = [outsideSocket, tabTwo].map((socket) => event(socket, "disconnect"));
    await request("/auth/logout", { method: "POST", token: outsider.token, status: 204 });
    await Promise.all(disconnected);
    assert.ok(await prisma.revokedSession.findUnique({
      where: { tokenHash: createHash("sha256").update(outsider.token).digest("hex") }
    }));
    await request("/auth/me", { token: outsider.token, status: 401 });
    await openSocket(outsider.token, { allowed: false });
    await request("/auth/me", { token: loggedIn.data.token });
  });

  await t.test("normalized errors and throttling", async () => {
    const invalid = await request("/chats/direct", {
      method: "POST", token: alice.token, raw: "{", status: 400
    });
    assert.equal(invalid.data.code, "INVALID_JSON");
    assert.equal((await request("/not-a-route", { status: 404 })).data.code, "NOT_FOUND");
    for (let attempt = 0; attempt < 39; attempt++) {
      await request("/auth/login", { method: "POST", body: {}, status: 400 });
    }
    const limited = await request("/auth/login", { method: "POST", body: {}, status: 429 });
    assert.equal(limited.data.code, "RATE_LIMITED");
    assert.ok(Number(limited.response.headers.get("retry-after")) > 0);
    const budget = requestBudget(2, 1000);
    assert.equal(budget("test", 0).remaining, 1);
    assert.equal(budget("test", 1).retryAfter, 0);
    assert.equal(budget("test", 2).retryAfter, 1);
    assert.equal(budget("test", 1000).remaining, 1);
  });
});
