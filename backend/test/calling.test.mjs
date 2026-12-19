import { fixtureHeaders, fixtureJson, fixtureSocket } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { io as socketClient } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";
import test from "node:test";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use an isolated MySQL schema");
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CLIENT_URL = "https://calling.fixture.test";
process.env.CHATTY_STUN_URLS = "stun:stun.fixture.test:3478";
process.env.CHATTY_TURN_URLS = "turn:turn.fixture.test:3478?transport=udp,turns:turn.fixture.test:5349?transport=tcp";
const syntheticSecret = randomBytes(48).toString("hex");
process.env.CHATTY_TURN_SECRET = syntheticSecret;
process.env.CHATTY_TURN_RELAY_ONLY = "true";

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const event = (socket, name) => once(socket, name, { signal: AbortSignal.timeout(8000) });
const candidate = { candidate: "candidate:fixture-candidate", sdpMid: "0", sdpMLineIndex: 0 };

test("authorized calling lifecycle, endpoint ownership, reconnect and history", { timeout: 65000 }, async (t) => {
  const server = createServer(app);
  const hub = initSocket(server, { ringMs: 2500, connectMs: 4500, reconnectMs: 3500 });
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await hub.drainCalls();
    await hub.close();
    await hub.drainPresence();
    await prisma.$disconnect();
  });
  server.listen(0, "127.0.0.1");
  await event(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  async function api(path, { token, body, method = body ? "POST" : "GET", status = 200 } = {}) {
    const fetchResult = await fetch(base + "/api" + path, {
      method, signal: AbortSignal.timeout(10000), headers: {
        "Content-Type": "application/json", ...fixtureHeaders(token)
      }, body: body ? JSON.stringify(body) : undefined
    });
    assert.equal(fetchResult.status, status, method + " " + path);
    return fetchResult.status === 204 ? null : fixtureJson(fetchResult);
  }

  async function account(name) {
    const credentials = { email: randomUUID() + "@calling.test", password: randomUUID() };
    return { ...await api("/auth/register", { body: { name, ...credentials }, status: 201 }), credentials };
  }

  async function connect(account, allowed = true) {
    const socket = socketClient(base, { ...fixtureSocket(account.token), autoConnect: false, forceNew: true, reconnection: false });
    sockets.push(socket);
    const response = event(socket, allowed ? "connect" : "connect_error");
    socket.connect();
    await response;
    return socket;
  }

  const send = (socket, action, payload) => socket.timeout(5500).emitWithAck("call:" + action, payload);
  const assertCode = async (socket, action, payload, code) => assert.equal((await send(socket, action, payload)).code, code, action);
  const [alice, bob, outsider] = await Promise.all(["Alice", "Bob", "Outsider"].map(account));
  const [aliceSocket, bobSocket, secondBob, outsideSocket] = await Promise.all([alice, bob, bob, outsider].map((user) => connect(user)));
  const chat = (await api("/chats/direct", { token: alice.token, status: 201, body: { userId: bob.user.id } })).chat;
  const group = (await api("/chats/group", {
    token: alice.token, status: 201, body: { title: "Calls fixture", memberIds: [bob.user.id] }
  })).chat;
  const otherDirect = (await api("/chats/direct", {
    token: outsider.token, status: 201, body: { userId: bob.user.id }
  })).chat;
  const initiator = { id: randomUUID(), device: randomUUID(), chatId: chat.id, mode: "video" };
  const receiver = { id: initiator.id, device: randomUUID() };

  await t.test("ICE settings require authentication and return only short-lived derived credentials", async () => {
    await api("/calls/ice", { status: 401 });
    const value = await api("/calls/ice", { token: alice.token });
    assert.equal(value.iceTransportPolicy, "relay");
    assert.equal(value.iceServers.length, 2);
    const [, relay] = value.iceServers;
    assert.equal(relay.credential, createHmac("sha1", syntheticSecret).update(relay.username).digest("base64"));
    assert.ok(Number(relay.username.split(":")[0]) <= Math.floor(Date.now() / 1000) + 3600);
    assert.ok(!JSON.stringify(value).includes(syntheticSecret));
    await connect({ token: "invalid" }, false);
  });

  await t.test("unauthorized calls, duplicate attempts and non-owned signaling are rejected", async () => {
    await assertCode(outsideSocket, "start", initiator, "CHAT_NOT_FOUND");
    await assertCode(aliceSocket, "start", { ...initiator, chatId: group.id }, "DIRECT_CHAT_REQUIRED");
    const ring = event(bobSocket, "call:state");
    const started = await send(aliceSocket, "start", initiator);
    assert.ok(started.ok);
    assert.equal(started.call.status, "ringing");
    assert.equal((await ring)[0].status, "incoming");
    assert.equal((await send(aliceSocket, "start", initiator)).call.id, started.call.id);
    await assertCode(outsideSocket, "start", { ...initiator, id: randomUUID(), chatId: otherDirect.id }, "CALL_BUSY");
    await assertCode(outsideSocket, "accept", receiver, "CALL_NOT_FOUND");
    await assertCode(aliceSocket, "accept", initiator, "CALL_NOT_FOUND");
    await assertCode(bobSocket, "signal", { ...receiver, kind: "offer", generation: 1, sdp: "v=0" }, "CALL_NOT_FOUND");
    const otherDismissed = event(secondBob, "call:dismiss");
    assert.ok((await send(bobSocket, "accept", receiver)).ok);
    assert.equal((await otherDismissed)[0].id, receiver.id);
    await assertCode(secondBob, "accept", receiver, "CALL_NOT_FOUND");
    await assertCode(secondBob, "end", { ...receiver, reason: "ended" }, "CALL_NOT_FOUND");
    await assertCode(bobSocket, "end", { ...receiver, reason: "declined" }, "CALL_STATE_CHANGED");
  });

  await t.test("only the designated initiator can offer and only the accepted device can answer", async () => {
    await assertCode(bobSocket, "signal", { ...receiver, kind: "offer", generation: 1, sdp: "v=0" }, "CALL_STATE_CHANGED");
    await assertCode(bobSocket, "signal", { ...receiver, kind: "answer", generation: 1, sdp: "v=0" }, "CALL_STATE_CHANGED");
    const offer = event(bobSocket, "call:signal");
    assert.ok((await send(aliceSocket, "signal", { ...initiator, kind: "offer", generation: 1, sdp: "v=0" })).ok);
    assert.deepEqual((await offer)[0], { id: initiator.id, kind: "offer", generation: 1, sdp: "v=0" });
    await assertCode(aliceSocket, "signal", { ...initiator, kind: "connected", generation: 1 }, "CALL_STATE_CHANGED");
    await assertCode(secondBob, "signal", { ...receiver, kind: "answer", generation: 1, sdp: "v=0" }, "CALL_NOT_FOUND");
    const ice = event(bobSocket, "call:signal");
    assert.ok((await send(aliceSocket, "signal", { ...initiator, kind: "candidate", generation: 1, candidate })).ok);
    assert.deepEqual((await ice)[0].candidate, candidate);
    const answer = event(aliceSocket, "call:signal");
    assert.ok((await send(bobSocket, "signal", { ...receiver, kind: "answer", generation: 1, sdp: "v=0" })).ok);
    assert.equal((await answer)[0].kind, "answer");
    await assertCode(bobSocket, "signal", { ...receiver, kind: "answer", generation: 1, sdp: "v=0" }, "CALL_STATE_CHANGED");
    await send(aliceSocket, "signal", { ...initiator, kind: "connected", generation: 1 });
    const connected = event(aliceSocket, "call:state");
    await send(bobSocket, "signal", { ...receiver, kind: "connected", generation: 1 });
    assert.equal((await connected)[0].status, "connected");
  });

  await t.test("transport loss rebinds only the same device and rejects previous generations", async () => {
    const reconnecting = event(aliceSocket, "call:state");
    bobSocket.io.engine.close();
    assert.equal((await reconnecting)[0].status, "reconnecting");
    await assertCode(secondBob, "resume", { ...receiver, device: randomUUID() }, "CALL_NOT_FOUND");
    const replacement = await connect(bob);
    const restart = event(aliceSocket, "call:restart");
    assert.ok((await send(replacement, "resume", receiver)).ok);
    assert.equal((await restart)[0].id, receiver.id);
    const offer = event(replacement, "call:signal");
    assert.ok((await send(aliceSocket, "signal", { ...initiator, kind: "offer", generation: 2, sdp: "v=0" })).ok);
    assert.equal((await offer)[0].generation, 2);
    await assertCode(replacement, "signal", { ...receiver, kind: "candidate", generation: 1, candidate }, "CALL_STATE_CHANGED");
    const ended = event(replacement, "call:finished");
    assert.ok((await send(aliceSocket, "end", { ...initiator, reason: "ended" })).ok);
    assert.equal((await ended)[0].outcome, "ended");
    await assertCode(replacement, "signal", { ...receiver, kind: "answer", generation: 2, sdp: "v=0" }, "CALL_NOT_FOUND");
    await assertCode(aliceSocket, "start", initiator, "CALL_ID_USED");
  });

  await t.test("timeouts generate private missed history and role-scoped read markers", async () => {
    const call = { ...initiator, id: randomUUID(), mode: "voice" };
    assert.ok((await send(aliceSocket, "start", call)).ok);
    const finish = event(aliceSocket, "call:finished");
    const historyReady = event(secondBob, "call:history-changed");
    assert.equal((await finish)[0].outcome, "missed");
    await historyReady;
    const data = await api("/calls/history", { token: bob.token });
    assert.equal(data.unread, 1);
    assert.ok(data.entries.some((entry) => entry.outcome === "missed" && entry.id === call.id));
    assert.deepEqual((await api("/calls/history", { token: outsider.token })).entries, []);
    await api("/calls/history/missed", { token: outsider.token, method: "PATCH", status: 204 });
    assert.equal((await api("/calls/history?countOnly=1", { token: bob.token })).unread, 1);
    await api("/calls/history/missed", { token: bob.token, method: "PATCH", status: 204 });
    assert.equal((await api("/calls/history?countOnly=1", { token: bob.token })).unread, 0);
  });

  await t.test("membership loss and account revocation stop subsequent signaling", async () => {
    const call = { ...initiator, id: randomUUID() };
    assert.ok((await send(aliceSocket, "start", call)).ok);
    const separate = { ...receiver, id: call.id };
    assert.ok((await send(secondBob, "accept", separate)).ok);
    await prisma.chatMember.delete({ where: { chatId_userId: { chatId: chat.id, userId: bob.user.id } } });
    await assertCode(secondBob, "signal", { ...separate, kind: "media", video: true, sharing: false }, "CHAT_NOT_FOUND");
    assert.deepEqual((await api("/calls/history", { token: bob.token })).entries, []);
    await prisma.chatMember.create({ data: { chatId: chat.id, userId: bob.user.id } });
    const ended = event(aliceSocket, "call:finished");
    await api("/auth/logout", { token: bob.token, method: "POST", status: 204 });
    assert.equal((await ended)[0].id, call.id);
    await delay(20);
    assert.equal(secondBob.connected, false);
  });
});
