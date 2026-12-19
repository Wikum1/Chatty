import { fixtureHeaders, fixtureJson } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");

async function fixture(t) {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
  });

  async function api(path, { actor, body, method = body ? "POST" : "GET", status = 200 } = {}) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, {
      method, signal: AbortSignal.timeout(7500), headers: { "Content-Type": "application/json", ...fixtureHeaders(actor?.token) },
      body: body && JSON.stringify(body)
    });
    const result = response.status === 204 ? null : await fixtureJson(response);
    assert.equal(response.status, status, path + " " + (result?.code ?? ""));
    return result;
  }
  const account = (name) => api("/auth/register", { body: { name, email: randomUUID() + "@fixture.test", password: randomUUID() }, status: 201 });
  return { api, account };
}

test("chat folders are account-scoped and edit history is author-only, opt-in and revocable", { timeout: 30000 }, async (t) => {
  const { api, account } = await fixture(t);
  const [owner, peer, stranger] = await Promise.all(["Folder owner", "Folder peer", "Folder stranger"].map(account));
  const chat = (await api("/chats/group", { actor: owner, body: { title: "Folder test group", memberIds: [peer.user.id] }, status: 201 })).chat;
  const folders = (actor) => api("/folders", { actor });
  const createFolder = (actor, name, status = 201) => api("/folders", { actor, body: { name }, status });

  const folder = (await createFolder(owner, "Project")).folder;
  await createFolder(owner, "project", 409);
  const unrelated = (await createFolder(stranger, "Project")).folder;
  assert.deepEqual((await folders(peer)).folders, []);
  assert.deepEqual((await folders(stranger)).folders, [unrelated]);
  const change = (actor, folderId, included, status = 204) => api("/folders/" + folderId + "/chats/" + chat.id,
    { actor, method: "PUT", body: { included }, status });
  await change(peer, folder.id, true, 404);
  await change(stranger, unrelated.id, true, 404);
  await Promise.all([change(owner, folder.id, true), change(owner, folder.id, true)]);
  assert.deepEqual((await folders(owner)).folders[0].chatIds, [chat.id]);
  await api("/folders/" + folder.id, { actor: owner, body: { name: "Project work" }, method: "PATCH", status: 204 });
  assert.equal((await folders(owner)).folders[0].name, "Project work");
  const peerFolder = (await createFolder(peer, "Shared work")).folder;
  await change(peer, peerFolder.id, true);

  const send = async (content) => (await api("/messages", { actor: owner, body: { chatId: chat.id, content }, status: 201 })).message;
  const edit = (message, content) => api("/messages/" + message.id, { actor: owner, method: "PUT", body: { content } });
  const views = async (message, actor = owner, status = 200) => (await api("/messages/" + message.id + "/revisions", { actor, status })).entries;
  const enable = (saveEditHistory) => api("/users/preferences", { actor: owner, method: "PATCH", body: { saveEditHistory } });

  const item = await send("Original text");
  await edit(item, "Before opt in");
  assert.deepEqual(await views(item), []);
  await enable(true);
  await edit(item, "After opt in");
  await edit(item, "After opt in");
  assert.deepEqual((await views(item)).map(({ content }) => content), ["Before opt in"]);
  await views(item, peer, 404);
  await views(item, stranger, 404);
  const peerHistory = await api("/messages/" + chat.id, { actor: peer });
  assert.ok(!JSON.stringify(peerHistory).includes("Before opt in"));
  const range = new URLSearchParams({ since: new Date(Date.parse(item.createdAt) + 1).toISOString() });
  assert.deepEqual((await api("/messages/" + chat.id + "?" + range, { actor: peer })).messages, []);

  await prisma.messageRevision.updateMany({ where: { messageId: item.id }, data: { replacedAt: new Date(0) } });
  assert.deepEqual(await views(item), []);
  await edit(item, "Last text");
  assert.equal((await views(item)).length, 1);
  await Promise.all([enable(false), edit(item, "Edit concurrent with opt out")]);
  assert.equal(await prisma.messageRevision.count({ where: { messageId: item.id } }), 0);
  assert.deepEqual(await views(item), []);

  await enable(true);
  await edit(item, "Saved one last time");
  await api("/messages/" + item.id + "/everyone", { actor: owner, method: "DELETE" });
  assert.equal(await prisma.messageRevision.count({ where: { messageId: item.id } }), 0);
  await views(item, owner, 404);

  await api("/chats/" + chat.id + "/members/" + peer.user.id, { actor: owner, method: "DELETE" });
  assert.deepEqual((await folders(peer)).folders[0].chatIds, []);
  await api("/folders/" + folder.id, { actor: owner, method: "DELETE", status: 204 });
  assert.deepEqual((await folders(owner)).folders, []);
});

test("group permissions and mentions follow current membership and stable account IDs", { timeout: 30000 }, async (t) => {
  const { api, account } = await fixture(t);
  const [owner, member, outsider] = await Promise.all(["Group admin", "Group member", "Group outsider"].map(account));
  const suffix = randomUUID().slice(0, 6);
  const memberHandle = "member_" + suffix;
  const unrelatedHandle = "out_" + suffix;
  const setName = (actor, username) => api("/users/profile", { actor, method: "PATCH", body: { username } });
  await setName(member, memberHandle);
  await setName(outsider, unrelatedHandle);
  const chat = (await api("/chats/group", { actor: owner, body: { title: "Role test group", memberIds: [member.user.id] }, status: 201 })).chat;
  const group = "/chats/" + chat.id;
  const post = async (actor, content, status = 201) => (await api("/messages", { actor, body: { chatId: chat.id, content }, status })).message;
  const setPermissions = (actor, body, status = 200) => api(group + "/group-permissions", { actor, method: "PATCH", body, status });
  const pin = (actor, message, status) => api("/messages/" + chat.id + "/pins/" + message.id, { actor, method: "PUT", body: { pinned: true }, status });
  const add = (actor, userId, status) => api(group + "/members", { actor, body: { userId }, status });
  const role = (actor, userId, role, status) => api(group + "/members/" + userId + "/role", { actor, method: "PATCH", body: { role }, status });

  const announcement = await post(owner, "Hello @" + memberHandle.toUpperCase() + ", not @" + unrelatedHandle + ".");
  assert.deepEqual(announcement.mentions, [{ username: memberHandle, userId: member.user.id }]);
  assert.deepEqual((await post(owner, "person@" + memberHandle + ".example")).mentions, []);
  const notices = (await api("/users/notifications", { actor: member })).entries;
  assert.equal(notices.find(({ message }) => message.id === announcement.id).message.mentions[0].userId, member.user.id);
  await setPermissions(member, { membersCanPin: true }, 403);
  await pin(member, announcement, 403);
  await add(member, outsider.user.id, 403);
  await role(owner, owner.user.id, "MEMBER", 409);
  await role(member, member.user.id, "ADMIN", 403);

  const userMessage = await post(member, "Old member message");
  const scheduleId = randomUUID();
  await api(group + "/scheduled", { actor: member, body: { id: scheduleId, content: "Queued before role change",
    sendAt: new Date(Date.now() + 120000).toISOString() }, status: 201 });
  await setPermissions(owner, { membersCanPin: true, membersCanInvite: true, membersCanSend: false });
  await pin(member, announcement, 200);
  await add(member, outsider.user.id, 201);
  await post(member, "Posting is restricted", 403);
  await api("/messages/" + userMessage.id, { actor: member, method: "PUT", body: { content: "No edit" }, status: 403 });
  await api(group + "/expiration", { actor: member, method: "PATCH", body: { seconds: 3600 }, status: 403 });
  await prisma.scheduledMessage.update({ where: { id: scheduleId }, data: { sendAt: new Date(1) } });
  const { maintainMessages } = await import("../dist/services/scheduled-messages.service.js");
  await maintainMessages();
  assert.equal((await prisma.scheduledMessage.findUnique({ where: { id: scheduleId } })).state, "FAILED");

  await setName(member, memberHandle + "_new");
  await setName(outsider, memberHandle);
  const edited = (await api("/messages/" + announcement.id, { actor: owner, method: "PUT",
    body: { content: "Updated: @" + memberHandle } })).message;
  assert.deepEqual(edited.mentions, [{ username: memberHandle, userId: member.user.id }]);
  await api("/users/block/" + owner.user.id, { actor: member, body: {} });
  assert.deepEqual((await post(owner, "Greeting @" + memberHandle + "_new")).mentions, []);
  await role(owner, member.user.id, "ADMIN", 204);
  await post(member, "A new admin can publish");
  await role(owner, owner.user.id, "MEMBER", 204);
  await setPermissions(owner, { membersCanPin: false }, 403);
});
