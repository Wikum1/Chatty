import { fixtureHeaders, fixtureJson, fixtureSocket } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { io as socketClient } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/);
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const event = (target, name) => once(target, name, { signal: AbortSignal.timeout(7000) });

test("group calling enforces chat access, paired generations, device rebinding and revocation", { timeout: 45000 }, async (t) => {
  const server = createServer(app);
  const hub = initSocket(server, { reconnectMs: 5000 });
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
  const root = "http://127.0.0.1:" + server.address().port;
  async function api(path, { token, body, method = body ? "POST" : "GET", status = 200 } = {}) {
    const response = await fetch(root + "/api" + path, { method, signal: AbortSignal.timeout(10000), headers: {
      "Content-Type": "application/json", ...fixtureHeaders(token)
    }, body: body && JSON.stringify(body) });
    assert.equal(response.status, status, path);
    return fixtureJson(response);
  }

  async function actor(name) {
    const account = await api("/auth/register", { status: 201,
      body: { name, email: randomUUID() + "@fixture.test", password: randomUUID() } });
    const socket = socketClient(root, { ...fixtureSocket(account.token), autoConnect: false, forceNew: true, reconnection: false });
    sockets.push(socket);
    const connected = event(socket, "connect");
    socket.connect();
    await connected;
    return { ...account, socket, device: randomUUID() };
  }

  const [a, b, c, d, e, outsider] = await Promise.all(["Group A", "Group B", "Group C", "Group D", "Group E", "Group outsider"].map(actor));
  const { chat } = await api("/chats/group", { token: a.token, status: 201,
    body: { title: "Fixture call", memberIds: [b.user.id, c.user.id, d.user.id, e.user.id] } });
  const direct = (await api("/chats/direct", { token: b.token, body: { userId: outsider.user.id }, status: 201 })).chat;
  const id = randomUUID();
  const request = (actor, name, data = {}) => actor.socket.timeout(5500).emitWithAck("group-call:" + name, { id, device: actor.device, ...data });
  const ring = event(b.socket, "group-call:invite");
  const start = await request(a, "start", { chatId: chat.id, mode: "video" });
  assert.ok(start.ok);
  assert.equal((await ring)[0].openedBy, a.user.id);
  assert.equal((await request(outsider, "lookup", { chatId: chat.id })).code, "CHAT_NOT_FOUND");
  assert.equal((await request(outsider, "join")).code, "CHAT_NOT_FOUND");
  assert.equal((await request(b, "lookup", { chatId: chat.id })).call.id, id);
  for (const person of [b, c, d]) assert.ok((await request(person, "join")).ok);
  assert.equal((await request(e, "join")).code, "GROUP_CALL_FULL");
  const directBusy = await outsider.socket.timeout(5500).emitWithAck("call:start",
    { id: randomUUID(), device: outsider.device, chatId: direct.id, mode: "voice" });
  assert.equal(directBusy.code, "CALL_BUSY");
  const packet = { targetId: b.user.id, fromGeneration: 1, targetGeneration: 1, kind: "offer", sdp: "v=0\r\n" };
  const offer = event(b.socket, "group-call:signal");
  assert.ok((await request(a, "signal", packet)).ok);
  const [forwarded] = await offer;
  assert.equal(forwarded.senderId, a.user.id);
  assert.equal(forwarded.device, undefined);
  assert.equal((await request(a, "signal", { ...packet, fromGeneration: 2 })).code, "GROUP_CALL_NOT_FOUND");
  assert.equal((await request(a, "signal", { ...packet, device: randomUUID() })).code, "GROUP_CALL_NOT_FOUND");

  const previousSocket = b.socket.id;
  const offline = event(a.socket, "group-call:state");
  const bLost = event(b.socket, "disconnect");
  b.socket.io.engine.close();
  await bLost;
  const [offlineView] = await offline;
  assert.equal(offlineView.participants.find(({ userId }) => userId === b.user.id).available, false);
  const ready = event(b.socket, "connect");
  b.socket.connect();
  await ready;
  assert.notEqual(b.socket.id, previousSocket);
  const resume = await request(b, "resume");
  assert.equal(resume.call.generation, 2);
  assert.equal((await request(a, "signal", packet)).code, "GROUP_CALL_NOT_FOUND");
  const forwardedAfter = event(b.socket, "group-call:signal");
  assert.ok((await request(a, "signal", { ...packet, targetGeneration: 2 })).ok);
  assert.equal((await forwardedAfter)[0].targetGeneration, 2);
  const changed = await request(b, "restart");
  assert.equal(changed.call.generation, 3);

  const kicked = event(c.socket, "group-call:finished");
  await api("/chats/" + chat.id + "/members/" + c.user.id, { token: a.token, method: "DELETE" });
  assert.equal((await kicked)[0].reason, "access");
  assert.equal((await request(c, "join")).code, "CHAT_NOT_FOUND");
  const blocked = event(a.socket, "group-call:finished");
  await api("/users/block/" + b.user.id, { token: a.token, body: {} });
  assert.equal((await blocked)[0].reason, "blocked");
  assert.equal((await request(a, "join")).code, "GROUP_CALL_BLOCKED");
  assert.ok((await request(b, "end")).ok);
  assert.ok((await request(d, "end")).ok);
  await delay(25);
  assert.equal((await request(e, "lookup", { chatId: chat.id })).call, null);
});
