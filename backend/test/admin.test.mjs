import { fixtureHeaders, fixtureJson, fixtureSocket } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CHATTY_AI_PROVIDER = "";
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const { maintainMessages } = await import("../dist/services/scheduled-messages.service.js");
const event = (target, name) => once(target, name, { signal: AbortSignal.timeout(9000) });

test("administration scopes reports and account actions, protects chats, and enforces maintenance", { timeout: 60_000 }, async (t) => {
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
    const response = await fetch(base + "/api" + path, { method, signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/json", ...fixtureHeaders(actor?.token) }, body: body && JSON.stringify(body) });
    const data = await fixtureJson(response);
    assert.equal(response.status, status, method + " " + path + " " + (data.code ?? ""));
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
  const admin = await account("Fixture administrator");
  const moderator = await account("Fixture moderator");
  const alice = await account("Fixture participant Alice");
  const bob = await account("Fixture participant Bob");
  await prisma.adminAccess.createMany({ data: [
    { userId: admin.user.id, role: "ADMIN" }, { userId: moderator.user.id, role: "MODERATOR" }
  ] });
  assert.deepEqual(await api("/admin/access", alice), { role: null });
  assert.deepEqual(await api("/admin/access", moderator), { role: "MODERATOR" });
  for (const endpoint of ["/admin/overview", "/admin/users", "/admin/audit"]) await api(endpoint, moderator, { status: 403 });
  await api("/admin/reports", alice, { status: 403 });
  await api("/admin/overview", null, { status: 401 });

  const { chat } = await api("/chats/direct", alice, { body: { userId: bob.user.id }, status: 201 });
  const privateContent = "Fixture private content";
  const { message } = await api("/messages", bob, { body: { chatId: chat.id, content: privateContent }, status: 201 });
  const { reportId } = await api("/reports", alice, { body: { chatId: chat.id, targetUserId: bob.user.id,
    messageId: message.id, reason: "ABUSE", note: "Reporter supplied note" }, status: 202 });
  const queue = await api("/admin/reports", moderator);
  const report = queue.reports.find((entry) => entry.id === reportId);
  assert.equal(report.note, "Reporter supplied note");
  assert.equal(report.source, "message");
  assert.equal("chatId" in report || "messageId" in report || JSON.stringify(report).includes(privateContent), false);
  for (const actor of [admin, moderator]) await api("/messages/" + chat.id, actor, { status: 404 });
  const review = await api("/admin/reports/" + reportId, moderator, { method: "PUT", body: { status: "REVIEWED" } });
  assert.equal(review.report.status, "REVIEWED");
  const users = await api("/admin/users?query=" + bob.user.id, admin);
  assert.equal(users.users[0].id, bob.user.id);
  for (const field of ["email", "password", "mfaSecret", "sessionVersion"]) assert.equal(field in users.users[0], false);

  const sender = await socketFor(alice);
  const peer = await socketFor(bob);
  const announcement = event(sender, "service_status");
  const status = { maintenance: true, announcement: "Fixture maintenance" };
  await api("/admin/status", moderator, { method: "PUT", body: status, status: 403 });
  await api("/admin/status", admin, { method: "PUT", body: status });
  assert.equal((await announcement)[0].announcement, status.announcement);
  assert.equal((await api("/service-status")).maintenance, true);
  const outgoing = { chatId: chat.id, content: "Fixture message during maintenance" };
  await api("/messages", alice, { body: outgoing, status: 503 });
  assert.equal((await sender.timeout(8000).emitWithAck("send_message", outgoing)).code, "SERVICE_MAINTENANCE");
  await api("/messages/" + chat.id, alice);
  const scheduled = await prisma.scheduledMessage.create({ data: {
    id: randomUUID(), chatId: chat.id, senderId: bob.user.id, content: "Fixture scheduled text", sendAt: new Date(Date.now() - 1000)
  } });
  const checkScheduled = async (state) => assert.equal((await prisma.scheduledMessage.findUniqueOrThrow({ where: { id: scheduled.id } })).state, state);
  await maintainMessages();
  await checkScheduled("PENDING");
  await api("/admin/status", admin, { method: "PUT", body: { maintenance: false, announcement: "" } });
  const target = "/admin/users/" + bob.user.id + "/suspension";
  await api(target, moderator, { method: "PUT", body: { suspended: true }, status: 403 });
  const disconnected = event(peer, "disconnect");
  await api(target, admin, { method: "PUT", body: { suspended: true } });
  await disconnected;
  await api("/auth/me", bob, { status: 401 });
  await api("/auth/login", null, { body: bob.credentials, status: 401 });
  await maintainMessages();
  await checkScheduled("PENDING");
  await api(target, admin, { method: "PUT", body: { suspended: false } });
  await api("/auth/me", bob, { status: 401 });
  assert.ok((await api("/auth/login", null, { body: bob.credentials })).token);
  await maintainMessages();
  await checkScheduled("SENT");
  assert.equal((await prisma.message.findUniqueOrThrow({ where: { id: message.id } })).content, privateContent);

  await api("/ai/tools", alice, { body: { task: "write", draft: "Fixture unshared draft", style: "professional",
    consent: true, provider: "gemini" }, status: 503 });
  const overview = await api("/admin/overview", admin);
  assert.equal(overview.health.database, "reachable");
  assert.ok(overview.metrics.errors.some((entry) => entry.code === "AI_NOT_CONFIGURED"));
  assert.ok(overview.metrics.ai.tools.failed >= 1);
  assert.equal(JSON.stringify(overview).includes("Fixture unshared draft"), false);
  const audit = await api("/admin/audit", admin);
  assert.ok(audit.entries.some((entry) => entry.actorId === moderator.user.id && entry.action === "REPORT_REVIEWED"));
  assert.ok(audit.entries.some((entry) => entry.actorId === admin.user.id && entry.action === "SUSPEND_USER"));
  assert.ok(audit.entries.some((entry) => entry.action === "RESTORE_USER"));
  assert.equal(audit.entries.filter((entry) => entry.action === "UPDATE_SERVICE_STATUS").length, 2);
});
