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

test("community and channel access follows enrollment, publishing roles and bans", { timeout: 30000 }, async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
  });

  async function api(path, { token, body, method = body ? "POST" : "GET", status = 200 } = {}) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, {
      method, signal: AbortSignal.timeout(7500), headers: { "Content-Type": "application/json", ...fixtureHeaders(token) },
      body: body && JSON.stringify(body)
    });
    const result = status === 204 ? null : await fixtureJson(response);
    assert.equal(response.status, status, path + " " + JSON.stringify(result?.code ?? result?.error ?? ""));
    return result;
  }

  const account = (name) => api("/auth/register", { body: { name, email: randomUUID() + "@fixture.test", password: randomUUID() }, status: 201 });
  const [admin, member, outsider] = await Promise.all(["Channel owner", "Channel member", "Channel outsider"].map(account));
  const create = (title, isPublic) => api("/communities", { token: admin.token, body: { title, public: isPublic }, status: 201 });
  const [privateCommunity, publicCommunity] = await Promise.all([create("Private fixture space", false), create("Public fixture space", true)]);
  const secret = "/communities/" + privateCommunity.community.id;
  const space = "/communities/" + publicCommunity.community.id;
  const discover = (token) => api("/communities", { token });

  assert.ok((await discover(member.token)).entries.some(({ id }) => id === publicCommunity.community.id));
  assert.ok(!(await discover(member.token)).entries.some(({ id }) => id === privateCommunity.community.id));
  await api(secret + "/join", { token: member.token, body: {}, status: 404 });
  await api(secret + "/invite", { token: admin.token, body: { userId: member.user.id }, status: 403 });
  await api("/contacts/" + member.user.id, { token: admin.token, body: {}, status: 202 });
  await api("/contacts/" + admin.user.id, { token: member.token, method: "PATCH", body: { action: "accept" } });
  await api(secret + "/invite", { token: admin.token, body: { userId: member.user.id }, status: 204 });
  assert.equal((await discover(member.token)).entries.find(({ id }) => id === privateCommunity.community.id).member.joinedAt, null);
  await api(secret + "/channels", { token: member.token, status: 404 });
  await api(secret + "/join", { token: member.token, body: {}, status: 204 });
  await api(secret + "/channels", { token: member.token });

  await api(space + "/join", { token: member.token, body: {}, status: 204 });
  await api(space + "/channels", { token: member.token, body: { title: "Member channel" }, status: 403 });
  const createChannel = (title, privateChannel) => api(space + "/channels", { token: admin.token, body: { title, privateChannel }, status: 201 });
  const [news, locked] = await Promise.all([createChannel("News channel", false), createChannel("Locked room", true)]);
  const newsPath = space + "/channels/" + news.channel.id;
  const lockedPath = space + "/channels/" + locked.channel.id;
  assert.deepEqual((await api(space + "/channels", { token: member.token })).entries.map(({ id }) => id), [news.channel.id]);
  await api(space + "/channels", { token: outsider.token, status: 404 });
  await api(lockedPath + "/join", { token: member.token, body: {}, status: 404 });
  await api(newsPath + "/join", { token: member.token, body: {}, status: 204 });
  await api(lockedPath + "/invite", { token: admin.token, body: { userId: member.user.id }, status: 204 });
  await api("/messages/" + locked.channel.id, { token: outsider.token, status: 404 });
  await api("/chats/" + news.channel.id + "/members", { token: admin.token, body: { userId: outsider.user.id }, status: 403 });

  const post = (token, status) => api("/messages", { token, body: { chatId: news.channel.id, content: "Channel announcement" }, status });
  await post(admin.token, 201);
  await post(member.token, 403);
  await api("/chats/" + news.channel.id + "/scheduled", { token: member.token, status: 403,
    body: { id: randomUUID(), content: "Scheduled channel update", sendAt: new Date(Date.now() + 300000).toISOString() } });
  await api("/messages/" + news.channel.id, { token: member.token });
  await api("/messages/" + locked.channel.id, { token: member.token });

  await api(lockedPath + "/members/" + member.user.id, { token: admin.token, method: "DELETE", status: 204 });
  await api("/messages/" + locked.channel.id, { token: member.token, status: 404 });
  await api(space + "/members/" + member.user.id, { token: admin.token, method: "DELETE", status: 204 });
  await api("/messages/" + news.channel.id, { token: member.token, status: 404 });
  assert.ok(!(await discover(member.token)).entries.some(({ id }) => id === publicCommunity.community.id));
  await api(space + "/join", { token: member.token, body: {}, status: 404 });
  await api(space + "/bans/" + member.user.id, { token: admin.token, method: "DELETE", status: 204 });
  await api(space + "/join", { token: member.token, body: {}, status: 204 });
  await api(newsPath + "/join", { token: member.token, body: {}, status: 204 });

  await api(space + "/members/" + admin.user.id, { token: admin.token, method: "DELETE", status: 204 });
  await post(member.token, 201);
  await api(space + "/members", { token: member.token });

  const reserved = (await create("Reserved fixture space", false)).community.id;
  const reservedPath = "/communities/" + reserved;
  await api(reservedPath + "/invite", { token: admin.token, body: { userId: member.user.id }, status: 204 });
  assert.ok((await discover(member.token)).entries.some(({ id }) => id === reserved));
  await api("/users/block/" + admin.user.id, { token: member.token, body: {} });
  assert.ok(!(await discover(member.token)).entries.some(({ id }) => id === reserved));
  await api(reservedPath + "/join", { token: member.token, body: {}, status: 404 });
  await api(secret + "/channels", { token: member.token });
});
