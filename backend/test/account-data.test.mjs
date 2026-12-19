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

test("account export, deletion, discoverability and reports preserve peer content and authorization", { timeout: 30_000 }, async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
  });
  async function api(path, { token, body, method = body ? "POST" : "GET", status = 200 } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, signal: AbortSignal.timeout(7500), headers: { "Content-Type": "application/json", ...fixtureHeaders(token) },
      body: body && JSON.stringify(body)
    });
    assert.equal(response.status, status, path);
    return status === 204 ? null : fixtureJson(response);
  }
  async function account(name) {
    const credentials = { email: `${randomUUID()}@fixture.test`, password: randomUUID() };
    const account = await api("/auth/register", { body: { name, ...credentials }, status: 201 });
    return { ...account, credentials };
  }
  const [alice, bob, eve] = await Promise.all([account("Privacy Alice"), account("Privacy Bob"), account("Privacy Eve")]);
  const { chat } = await api("/chats/direct", { token: alice.token, body: { userId: bob.user.id }, status: 201 });
  const group = (await api("/chats/group", { token: alice.token, body: { title: "Privacy group", memberIds: [bob.user.id] }, status: 201 })).chat;
  const post = (owner, chatId, content) => api("/messages", {
    token: owner.token, body: { chatId, content, clientMessageId: randomUUID() }, status: 201
  });
  const shared = (await post(alice, chat.id, "Shared history stays available.")).message;
  await post(bob, chat.id, "Peer text stays out of Alice’s export.");

  const exactEmail = `/users/search?q=${encodeURIComponent(alice.credentials.email)}`;
  const before = await api(exactEmail, { token: bob.token });
  assert.equal(before.users.find(({ id }) => id === alice.user.id).email, undefined);
  await api("/users/preferences", { token: alice.token, method: "PATCH", body: { discoverable: false } });
  assert.deepEqual(await api(exactEmail, { token: bob.token }), { users: [] });

  const abuse = { chatId: chat.id, targetUserId: alice.user.id, messageId: shared.id, reason: "OTHER", note: "Fixture report" };
  await api("/reports", { token: eve.token, body: abuse, status: 404 });
  await api("/reports", { token: bob.token, body: { ...abuse, messageId: 1234567 }, status: 404 });
  const submitted = await api("/reports", { token: bob.token, body: abuse, status: 202 });
  assert.deepEqual(await api("/reports", { token: bob.token, body: abuse, status: 202 }), submitted);
  assert.equal((await prisma.abuseReport.findUniqueOrThrow({ where: { id: submitted.reportId } })).note, "Fixture report");
  assert.deepEqual(Object.keys(submitted), ["reportId"]);

  const password = alice.credentials.password;
  const exportPath = "/auth/security/export";
  await api(exportPath, { token: alice.token, body: { password: "wrong" }, status: 401 });
  const archive = await api(exportPath, { token: alice.token, body: { password } });
  assert.equal(archive.profile.email, alice.credentials.email);
  assert.deepEqual(archive.sentMessages.map(({ id }) => id), [shared.id]);
  const archiveText = JSON.stringify(archive);
  for (const forbidden of ["Peer text stays", "sessionHash", "tokenHash", "mfaSecret", "requestFingerprint", password]) assert.ok(!archiveText.includes(forbidden));

  await api("/auth/security/delete", { token: alice.token, body: { password, confirm: "DELETE" }, status: 204 });
  await api("/auth/me", { token: alice.token, status: 401 });
  await api("/auth/login", { body: alice.credentials, status: 401 });
  const tombstone = await prisma.user.findUniqueOrThrow({ where: { id: alice.user.id } });
  assert.ok(tombstone.deletedAt && tombstone.email !== alice.credentials.email);
  assert.equal(tombstone.name, "Deleted account");
  const membership = await prisma.chatMember.findUniqueOrThrow({ where: { chatId_userId: { chatId: group.id, userId: bob.user.id } } });
  assert.equal(membership.role, "ADMIN");
  assert.equal(await prisma.chatMember.findUnique({ where: { chatId_userId: { chatId: group.id, userId: alice.user.id } } }), null);
  const history = await api(`/messages/${chat.id}`, { token: bob.token });
  assert.equal(history.messages.find(({ id }) => id === shared.id).content, shared.content);
  await api("/messages", { token: bob.token, body: { chatId: chat.id, content: "cannot send to a closed account", clientMessageId: randomUUID() }, status: 404 });
});
