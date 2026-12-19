import { fixtureHeaders, fixtureJson, fixtureSocket } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

const db = process.env.CHATTY_TEST_DATABASE_URL;
assert.ok(db && /^\/chatty_attachment_test_[a-z0-9_]+$/.test(new URL(db).pathname),
  "Set CHATTY_TEST_DATABASE_URL to a dedicated chatty_attachment_test_* schema");
process.env.DATABASE_URL = db;
process.env.CLIENT_URL = "https://chatty.test";
process.env.JWT_SECRET = randomBytes(48).toString("hex");
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");

const event = (emitter, name) => once(emitter, name, { signal: AbortSignal.timeout(5000) });

test("paged history, authorized search, delivery, idempotency and reconnection", { timeout: 60000 }, async (t) => {
  const server = createServer(app);
  const hub = initSocket(server);
  const sockets = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await hub.close();
    await hub.drainPresence();
    await prisma.$disconnect();
  });
  server.listen(0, "127.0.0.1");
  await event(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { token, method = "GET", body, status = 200 } = {}) {
    const response = await fetch(base + "/api" + path, {
      method, signal: AbortSignal.timeout(10000),
      headers: {
        ...fixtureHeaders(token),
        ...(body !== undefined && { "Content-Type": "application/json" })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (Array.isArray(status)) assert.ok(status.includes(response.status), `${method} ${path} returned ${response.status}`);
    else assert.equal(response.status, status, `${method} ${path}`);
    return { data: await fixtureJson(response), status: response.status };
  }
  async function register(name) {
    return (await request("/auth/register", { method: "POST", status: 201,
      body: { name, email: `${randomUUID()}@chatty.test`, password: randomUUID() } })).data;
  }
  const alice = await register("History sender");
  const bob = await register("Receipt recipient");
  const charlie = await register("Second recipient");
  const outside = await register("Outside account");
  async function group(title, memberIds) {
    return (await request("/chats/group", { token: alice.token, method: "POST", status: 201, body: { title, memberIds } })).data.chat;
  }
  const main = await group("Messaging regression", [bob.user.id, charlie.user.id]);
  const external = await group("Other chat", [outside.user.id]);
  const send = (user, chatId, content, clientMessageId = randomUUID(), status = 201) =>
    request("/messages", { token: user.token, method: "POST", status, body: { chatId, content, clientMessageId } });
  const getPage = (user, chatId, query = "") => request(`/messages/${chatId}${query}`, { token: user.token });
  const report = (user, chatId, kind, messageIds, status = 200) => request(`/messages/${chatId}/${kind}`, {
    token: user.token, method: "POST", body: { messageIds }, status
  });
  const connectUser = async (token) => {
    const socket = connect(base, { ...fixtureSocket(token), forceNew: true, autoConnect: false });
    sockets.push(socket);
    const ready = event(socket, "connect");
    socket.connect();
    await ready;
    return socket;
  };

  await t.test("backward pages stay stable and search is literal and authorized", async () => {
    await prisma.message.createMany({ data: Array.from({ length: 110 }, (_, n) => ({
      chatId: main.id, senderId: alice.user.id, content: n === 3 ? "Legacy needle has 50% accuracy" : `History sample ${n}`
    })) });
    const { data: latest } = await getPage(bob, main.id);
    assert.equal(latest.messages.length, 100);
    assert.ok(latest.beforeId > 0);
    assert.equal(latest.syncCursor.version, 0);
    const newMessage = await send(alice, main.id, "After the first page started");
    const { data: older } = await getPage(bob, main.id, `?before=${latest.beforeId}`);
    assert.equal(older.messages.length, 10);
    assert.equal(older.beforeId, null);
    assert.ok(older.messages.at(-1).id < latest.messages[0].id);
    assert.ok(latest.messages.at(-1).id < newMessage.data.message.id);
    assert.equal(new Set([...latest.messages, ...older.messages].map(({ id }) => id)).size, 110);

    const hit = await request(`/messages/${main.id}/search?q=needle`, { token: bob.token });
    assert.equal(hit.data.messages.length, 1);
    assert.equal(hit.data.messages[0].content, "Legacy needle has 50% accuracy");
    const special = await request(`/messages/${main.id}/search?q=%25`, { token: bob.token });
    assert.equal(special.data.messages.length, 1);
    await request(`/messages/${main.id}/search?q=needle`, { token: outside.token, status: 404 });
    await request(`/messages/${main.id}/sync?version=0`, { token: outside.token, status: 404 });
  });

  await t.test("lost acknowledgements and concurrent retries create one message and one unread increment", async () => {
    const listener = await connectUser(bob.token);
    let notifications = 0;
    listener.on("receive_message", () => { notifications++; });
    const notified = event(listener, "receive_message");
    const clientId = randomUUID();
    const unreadBefore = await prisma.chatMember.findUniqueOrThrow({ where: { chatId_userId: { chatId: main.id, userId: bob.user.id } } });
    const attempts = await Promise.all(Array.from({ length: 6 }, () => send(alice, main.id, "Exactly once", clientId, [200, 201])));
    const ids = attempts.map(({ data }) => data.message.id);
    assert.equal(new Set(ids).size, 1);
    assert.equal(attempts.filter(({ status }) => status === 201).length, 1);
    assert.equal(await prisma.message.count({ where: { chatId: main.id, clientMessageId: clientId } }), 1);
    await notified;
    assert.equal(notifications, 1);
    assert.equal(attempts[0].data.message.requestFingerprint, undefined);
    const unreadAfter = await prisma.chatMember.findUniqueOrThrow({ where: { chatId_userId: { chatId: main.id, userId: bob.user.id } } });
    assert.equal(unreadAfter.unreadCount, unreadBefore.unreadCount + 1);
    const creatorSocket = await connectUser(alice.token);
    const replay = await creatorSocket.timeout(5000).emitWithAck("send_message", {
      chatId: main.id, content: "Exactly once", clientMessageId: clientId
    });
    assert.equal(replay.message.id, ids[0]);
    assert.equal((await send(alice, main.id, "Different text", clientId, 409)).data.code, "MESSAGE_ID_REUSED");
    listener.disconnect();
    creatorSocket.disconnect();
  });

  await t.test("delivery and visibility are distinct and preserve other unread messages", async () => {
    const receiptChat = await group("Receipt regression", [bob.user.id, charlie.user.id]);
    const a = (await send(alice, receiptChat.id, "First unread")).data.message;
    const b = (await send(alice, receiptChat.id, "Second unread")).data.message;
    assert.equal(a.receipts.length, 2);
    assert.ok(a.receipts.every(({ deliveredAt, seenAt }) => !deliveredAt && !seenAt));
    const socket = await connectUser(alice.token);
    const deliveredEvent = event(socket, "message_receipts");
    await report(bob, receiptChat.id, "delivered", [a.id]);
    const delivered = (await deliveredEvent)[0].messages[0].receipts.find(({ userId }) => userId === bob.user.id);
    assert.ok(delivered.deliveredAt);
    assert.equal(delivered.seenAt, null);
    const seen = await report(bob, receiptChat.id, "seen", [a.id]);
    assert.equal(seen.data.seen.unreadCount, 1);
    assert.ok((await prisma.messageReceipt.findUniqueOrThrow({ where: { messageId_userId: { messageId: a.id, userId: bob.user.id } } })).seenAt);
    assert.equal((await report(bob, receiptChat.id, "seen", [a.id])).data.seen.messageIds.length, 0);
    await report(outside, receiptChat.id, "seen", [b.id], 404);
    const foreign = (await send(alice, external.id, "Other chat only")).data.message;
    await report(bob, receiptChat.id, "seen", [b.id, foreign.id], 404);
    const untouched = await prisma.messageReceipt.findUniqueOrThrow({ where: { messageId_userId: { messageId: b.id, userId: bob.user.id } } });
    assert.equal(untouched.seenAt, null);
    await report(charlie, receiptChat.id, "seen", [a.id]);
    const completed = (await getPage(alice, receiptChat.id)).data.messages.find(({ id }) => id === a.id);
    assert.ok(completed.receipts.every(({ deliveredAt, seenAt }) => deliveredAt && seenAt));
    socket.disconnect();
  });

  await t.test("reconnecting can catch up on new messages, edits, deletions, polls and receipt batches", async () => {
    const socket = await connectUser(bob.token);
    const original = (await send(alice, main.id, "Before offline edit")).data.message;
    const remove = (await send(alice, main.id, "Before offline delete")).data.message;
    const receiptA = (await send(alice, main.id, "First receipt batch item")).data.message;
    const receiptB = (await send(alice, main.id, "Second receipt batch item")).data.message;
    const { data: online } = await getPage(bob, main.id);
    socket.disconnect();
    await request(`/messages/${original.id}`, {
      token: alice.token, method: "PUT", body: { content: "Edited offline" }
    });
    await request(`/messages/${remove.id}/everyone`, { token: alice.token, method: "DELETE" });
    const poll = (await send(alice, main.id, JSON.stringify({ kind: "poll", question: "Offline poll", options: ["A", "B"] }))).data.message;
    await request(`/messages/${poll.id}/reactions`, { token: charlie.token, method: "POST", body: { emoji: "poll:1" }, status: 201 });
    await report(charlie, main.id, "delivered", [receiptA.id, receiptB.id]);

    const ready = event(socket, "connect");
    socket.connect();
    await ready;
    assert.equal((await socket.timeout(5000).emitWithAck("join_chat", main.id)).ok, true);
    const recovered = new Map();
    let cursor = online.syncCursor;
    let more = true;
    for (let page = 0; page < 20 && more; page++) {
      const response = await request(`/messages/${main.id}/sync?version=${cursor.version}&afterId=${cursor.id}&limit=1`, { token: bob.token });
      for (const message of response.data.messages) {
        assert.equal(recovered.has(message.id), false);
        recovered.set(message.id, message);
      }
      cursor = response.data.syncCursor;
      more = response.data.more;
    }
    assert.equal(more, false);
    assert.equal(recovered.get(original.id).content, "Edited offline");
    assert.equal(recovered.get(remove.id).deletedForEveryone, true);
    assert.equal(recovered.get(poll.id).reactions[0].emoji, "poll:1");
    assert.equal(recovered.get(receiptA.id).syncVersion, recovered.get(receiptB.id).syncVersion);
    assert.ok(recovered.get(receiptB.id).receipts.find(({ userId }) => userId === charlie.user.id).deliveredAt);
    assert.deepEqual((await request(`/messages/${main.id}/sync?version=${cursor.version}&afterId=${cursor.id}`,
      { token: bob.token })).data.messages, []);
  });
});
