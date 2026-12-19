import { fixtureHeaders, fixtureJson, fixtureSocket, mediaCookieHeader } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";
import test from "node:test";

const targetDatabase = process.env.CHATTY_TEST_DATABASE_URL;
assert.ok(targetDatabase && /^\/chatty_attachment_test_[a-z0-9_]+$/.test(new URL(targetDatabase).pathname),
  "Set CHATTY_TEST_DATABASE_URL to an isolated chatty_attachment_test_* schema");
process.env.DATABASE_URL = targetDatabase;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CLIENT_URL = "https://chatty.test";
const uploadRoot = await mkdtemp(join(tmpdir(), "chatty-advanced-uploads-"));
process.env.CHATTY_UPLOAD_DIR = uploadRoot;

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const { maintainMessages } = await import("../dist/services/scheduled-messages.service.js");
const { cleanupAttachments } = await import("../dist/services/attachment-cleanup.js");

test("advanced messaging and privacy", { timeout: 70000 }, async (t) => {
  const server = createServer(app);
  const hub = initSocket(server);
  const sockets = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await hub.close();
    await hub.drainPresence();
    await prisma.$disconnect();
    await rm(uploadRoot, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;

  async function request(path, { actor, body, method = body ? "POST" : "GET", status = 200, headers } = {}) {
    const response = await fetch(base + "/api" + path, {
      method, signal: AbortSignal.timeout(12000), headers: {
        "Content-Type": "application/json",
        ...fixtureHeaders(actor?.token),
        ...headers
      }, body: body === undefined ? undefined : JSON.stringify(body)
    });
    assert.equal(response.status, status, method + " " + path);
    const data = response.status === 204 ? undefined : await fixtureJson(response);
    return { data, response };
  }

  async function create(name) {
    const credentials = { email: randomUUID() + "@advanced.test", password: randomUUID() };
    const { data } = await request("/auth/register", { body: { name, ...credentials }, status: 201 });
    return { ...data, credentials };
  }

  async function group(actor, ...members) {
    const { data } = await request("/chats/group", {
      actor, body: { title: "Group " + randomUUID().slice(0, 8), memberIds: members.map(({ user }) => user.id) }, status: 201
    });
    return data.chat;
  }

  async function send(actor, chat, content, attributes) {
    const { data } = await request("/messages", { actor, body: { chatId: chat.id, content, ...attributes }, status: 201 });
    return data.message;
  }

  async function socketFor(actor) {
    const socket = connect(base, { ...fixtureSocket(actor.token), autoConnect: false, forceNew: true });
    sockets.push(socket);
    const ready = once(socket, "connect", { signal: AbortSignal.timeout(9000) });
    socket.connect();
    await ready;
    return socket;
  }

  const [alice, bob, carol, dan] = await Promise.all(["Alice", "Bob", "Carol", "Dan"].map(create));
  const source = await group(alice, bob);
  const destination = await group(alice, carol);
  const direct = (await request("/chats/direct", { actor: alice, body: { userId: dan.user.id }, status: 201 })).data.chat;
  const message = await send(bob, source, "Review https://example.test/notes.");
  const photoFixture = Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64");
  let copiedPhoto;

  await t.test("forward validates both chats, is atomic and idempotent, and scopes private media", async () => {
    const upload = (await request("/uploads", { actor: bob, body: {
      dataUrl: "data:image/gif;base64," + photoFixture.toString("base64"), fileName: "review.gif", mimeType: "image/gif", kind: "media"
    }, status: 201 })).data.file;
    const photo = await send(bob, source, "review.gif", { type: "IMAGE", attachmentId: upload.id });
    const endpoint = "/messages/" + source.id + "/forward";
    const body = { destination: destination.id, messageIds: [message.id, photo.id], operationId: randomUUID() };
    await request(endpoint, { actor: carol, body, status: 404 });
    await request(endpoint, { actor: bob, body, status: 404 });
    await request(endpoint, { actor: alice, body: { ...body, messageIds: [message.id, 2147483647] }, status: 404 });
    const results = await Promise.all([201, 200].map(async () => {
      const response = await fetch(base + "/api" + endpoint, {
        method: "POST", headers: { "Content-Type": "application/json", ...fixtureHeaders(alice.token) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(12000)
      });
      return { status: response.status, data: await fixtureJson(response) };
    }));
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 201]);
    assert.deepEqual(results[0].data.messages.map(({ id }) => id), results[1].data.messages.map(({ id }) => id));
    copiedPhoto = results[0].data.messages[1];
    assert.equal(copiedPhoto.forwarded, true);
    assert.equal(copiedPhoto.sharedAttachmentId, undefined);
    assert.equal(copiedPhoto.replyToId, null);
    assert.equal(copiedPhoto.attachment.fileName, "review.gif");
    await request(endpoint, { actor: alice, body: { ...body, messageIds: [message.id] }, status: 409 });
    const sentToDan = await request(endpoint, { actor: alice, body: { ...body, destination: direct.id }, status: 201 });
    assert.equal(sentToDan.data.messages[0].chatId, direct.id);
    const thumb = await request("/chats/" + destination.id + "/content/media", { actor: carol });
    assert.deepEqual(thumb.data.entries.map(({ message }) => message.id), [copiedPhoto.id]);
    await request("/chats/" + destination.id + "/content/media", { actor: bob, status: 404 });
    const media = await fetch(base + "/api/media/session", {
      method: "POST", headers: { ...fixtureHeaders(carol.token), Origin: "https://chatty.test", "X-Chatty-Media": "1" }
    });
    assert.equal(media.status, 204);
    const headers = { Cookie: mediaCookieHeader(media, carol.token) };
    const file = (id) => fetch(base + "/api/media/messages/" + id, { headers });
    assert.equal((await file(photo.id)).status, 404);
    assert.deepEqual(Buffer.from(await (await file(copiedPhoto.id)).arrayBuffer()), photoFixture);
    await request("/messages/" + photo.id + "/everyone", { actor: bob, method: "DELETE" });
    const cleanup = await cleanupAttachments({ dryRun: false });
    assert.equal(cleanup.removed, 0, "Forwarded copy keeps the shared blob");
    assert.deepEqual(Buffer.from(await (await file(copiedPhoto.id)).arrayBuffer()), photoFixture);
    await request("/chats/" + destination.id + "/members/" + carol.user.id, { actor: alice, method: "DELETE" });
    assert.equal((await file(copiedPhoto.id)).status, 404);
  });

  await t.test("stars stay private, group pins enforce roles, galleries filter, bulk removal is atomic", async () => {
    const path = "/messages/" + source.id;
    const set = { method: "PUT", body: { messageIds: [message.id], starred: true }, status: 204 };
    await request(path + "/stars", { actor: bob, ...set });
    await request(path + "/stars", { actor: bob, ...set });
    const starred = (await request("/messages/starred", { actor: bob })).data.entries;
    assert.deepEqual(starred.map(({ id }) => id), [message.id]);
    assert.equal((await request("/messages/starred", { actor: alice })).data.entries.length, 0);
    await request(path + "/pins/" + message.id, { actor: bob, method: "PUT", body: { pinned: true }, status: 403 });
    const pin = await request(path + "/pins/" + message.id, { actor: alice, method: "PUT", body: { pinned: true } });
    assert.ok(pin.data.message.pinnedAt);
    const list = await request("/chats/" + source.id + "/content/pins", { actor: bob });
    assert.deepEqual(list.data.entries.map(({ message }) => message.id), [message.id]);
    const gallery = await request("/chats/" + source.id + "/content/links", { actor: alice });
    assert.deepEqual(gallery.data.entries[0].links, ["https://example.test/notes"]);
    const aliceMessage = await send(alice, source, "Alice can remove this");
    await request(path + "/delete-selection", {
      actor: alice, body: { messageIds: [aliceMessage.id, message.id] }, status: 403
    });
    assert.equal((await prisma.message.findUnique({ where: { id: aliceMessage.id } })).deletedForEveryone, false);
    await request(path + "/delete-selection", { actor: alice, body: { messageIds: [aliceMessage.id] } });
    await request("/chats/" + source.id + "/members/" + bob.user.id, { actor: alice, method: "DELETE" });
    assert.equal((await request("/messages/starred", { actor: bob })).data.entries.length, 0);
    await request(path + "/stars/lookup", { actor: bob, body: { messageIds: [message.id] }, status: 404 });
  });

  await t.test("expiration hides content immediately and concurrent maintenance sends or expires once", async () => {
    const path = "/chats/" + direct.id;
    await request(path + "/expiration", { actor: alice, method: "PATCH", body: { seconds: 3600 } });
    const temporary = await send(alice, direct, "This content expires");
    assert.ok(new Date(temporary.expiresAt).getTime() > Date.now());
    const late = new Date(Date.now() - 2000);
    await prisma.message.update({ where: { id: temporary.id }, data: { expiresAt: late } });
    const history = await request("/messages/" + direct.id, { actor: dan });
    assert.equal(history.data.messages.find(({ id }) => id === temporary.id).content, "");
    const historySearch = await request("/messages/" + direct.id + "/search?q=expires", { actor: dan });
    assert.equal(historySearch.data.messages.length, 0);
    const expiresAt = new Date(Date.now() + 20000).toISOString();
    const schedule = { id: randomUUID(), content: "Scheduled once", sendAt: expiresAt };
    await request(path + "/scheduled", { actor: alice, body: schedule, status: 201 });
    await request(path + "/scheduled", { actor: alice, body: schedule, status: 201 });
    await request(path + "/scheduled/" + schedule.id, { actor: dan, method: "PATCH", body: { ...schedule, version: 0 }, status: 404 });
    const edited = { content: "Scheduled edit", sendAt: expiresAt, version: 0 };
    await request(path + "/scheduled/" + schedule.id, { actor: alice, method: "PATCH", body: edited });
    await request(path + "/scheduled/" + schedule.id, { actor: alice, method: "PATCH", body: edited, status: 409 });
    const cancelled = { ...schedule, id: randomUUID(), content: "Never send" };
    await request(path + "/scheduled", { actor: alice, body: cancelled, status: 201 });
    await request(path + "/scheduled/" + cancelled.id, { actor: alice, method: "DELETE", body: { version: 0 } });
    const temporaryGroup = await group(alice, bob);
    const removedSchedule = { ...schedule, id: randomUUID(), content: "Former member must not send" };
    const groupPath = "/chats/" + temporaryGroup.id;
    await request(groupPath + "/scheduled", { actor: bob, body: removedSchedule, status: 201 });
    await request(groupPath + "/members/" + bob.user.id, { actor: alice, method: "DELETE" });
    await request(groupPath + "/scheduled", { actor: bob, status: 404 });
    await request(groupPath + "/scheduled/" + removedSchedule.id, { actor: bob, method: "DELETE", body: { version: 0 }, status: 404 });
    const future = new Date(Date.now() + 40000);
    await Promise.all([maintainMessages(future), maintainMessages(future), maintainMessages(future)]);
    assert.equal(await prisma.message.count({ where: { chatId: direct.id, content: edited.content } }), 1);
    assert.equal(await prisma.message.count({ where: { chatId: direct.id, content: cancelled.content } }), 0);
    assert.equal(await prisma.message.count({ where: { chatId: temporaryGroup.id, content: removedSchedule.content } }), 0);
    assert.equal((await prisma.scheduledMessage.findUnique({ where: { id: removedSchedule.id } })).state, "FAILED");
    assert.ok((await prisma.message.findUnique({ where: { id: temporary.id } })).deletedForEveryone);
    const after = await request(path + "/scheduled", { actor: alice });
    assert.equal(after.data.entries.length, 0);
    const current = await prisma.chatMember.findUnique({ where: { chatId_userId: { chatId: direct.id, userId: dan.user.id } } });
    assert.equal(current.unreadCount, 3, "Two forwards and one scheduled send remain unread");
  });

  await t.test("preferences are personal and notification permission state does not leak", async () => {
    const path = "/chats/" + direct.id;
    await request(path + "/preferences", { actor: alice, method: "PATCH", body: {
      isMuted: true, wallpaperUrl: "https://example.test/background.png", bubbleTheme: "teal"
    } });
    await request(path + "/preferences", { actor: alice, method: "PATCH", body: { wallpaperUrl: "javascript:alert(0)" }, status: 400 });
    assert.deepEqual((await request(path + "/preferences", { actor: dan })).data, {
      isMuted: false, wallpaperUrl: null, bubbleTheme: null
    });
    const notification = (await request("/users/notifications", { actor: dan })).data;
    assert.equal(notification.unread, 3);
    assert.ok(notification.entries.every(({ message }) => message.chatId === direct.id));
    await request("/users/notifications", { actor: alice, method: "PATCH", body: { ids: [notification.entries[0].id] }, status: 204 });
    assert.equal((await request("/users/notifications?countOnly=1", { actor: dan })).data.unread, 3);
    await request("/users/notifications", { actor: dan, method: "PATCH", body: { all: true }, status: 204 });
    assert.equal((await request("/users/notifications?countOnly=1", { actor: dan })).data.unread, 0);
  });

  await t.test("stories, presence and active sessions enforce author and account boundaries", async () => {
    await request("/users/preferences", { actor: alice, method: "PATCH", body: { showOnline: false, showLastSeen: false } });
    await prisma.user.update({ where: { id: alice.user.id }, data: { isOnline: true, lastSeen: new Date() } });
    const people = await request("/users/search?q=Alice", { actor: dan });
    const profile = people.data.users.find(({ id }) => id === alice.user.id);
    assert.equal(profile.isOnline, false);
    assert.equal(profile.lastSeen, null);
    const snapshot = await request("/chats", { actor: dan });
    assert.equal(snapshot.data.chats.find(({ id }) => id === direct.id).members.find(({ userId }) => userId === alice.user.id).user.isOnline, false);
    const stories = "/users/stories";
    const copy = async (actor) => (await request(stories, { actor })).data.stories;
    const posted = await request(stories, { actor: alice, body: { content: "Out at lunch", private: true, isStatus: true }, status: 201 });
    const item = posted.data.story;
    assert.equal((await copy(dan)).length, 0);
    await request(stories + "/" + item.id, { actor: dan, method: "PATCH", body: { private: false }, status: 404 });
    await request(stories + "/" + item.id, { actor: alice, method: "PATCH", body: { private: false }, status: 204 });
    assert.ok((await copy(dan)).some(({ id }) => id === item.id));
    await request("/users/block/" + dan.user.id, { actor: alice, body: {} });
    assert.equal((await copy(dan)).length, 0);
    assert.equal((await request("/users/blocked", { actor: alice })).data.users[0].id, dan.user.id);
    await request("/users/block/" + dan.user.id, { actor: alice, method: "DELETE" });
    await maintainMessages(new Date(Date.now() + 2 * 86400000));
    assert.equal((await copy(alice)).length, 0);

    const other = (await request("/auth/login", { body: alice.credentials })).data;
    const remoteSocket = await socketFor(other);
    const sessions = (await request("/auth/sessions", { actor: alice })).data.sessions;
    assert.equal(sessions.length, 2);
    assert.ok(sessions.every((session) => !session.tokenHash));
    const remote = sessions.find(({ current }) => !current);
    await request("/auth/sessions/" + remote.id, { actor: dan, method: "DELETE", status: 404 });
    const disconnection = once(remoteSocket, "disconnect", { signal: AbortSignal.timeout(9000) });
    await request("/auth/sessions/" + remote.id, { actor: alice, method: "DELETE", status: 204 });
    await disconnection;
    await request("/auth/me", { actor: other, status: 401 });
    await request("/auth/me", { actor: alice });
  });
});
