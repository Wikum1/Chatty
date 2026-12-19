import { fixtureHeaders, fixtureJson } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { Prisma } from "@prisma/client";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid/");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = "chatty-push-session-compat-fixture-signing-key";
process.env.CLIENT_URL = "http://localhost:3000";
process.env.CHATTY_VAPID_SUBJECT = "";
process.env.CHATTY_VAPID_PUBLIC_KEY = "";
process.env.CHATTY_VAPID_PRIVATE_KEY = "";

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { removePushSubscriptions } = await import("../dist/services/push-subscriptions.js");
const { verifyToken } = await import("../dist/utils/jwt.js");

test("cleanup propagates schema errors other than a missing PushSubscription table", async () => {
  for (const [code, table] of [["P2021", "ActiveSession"], ["P2022", "PushSubscription"], ["P2034", "PushSubscription"]]) {
    const error = new Prisma.PrismaClientKnownRequestError("Fixture database error", {
      code, clientVersion: Prisma.prismaVersion.client, meta: { modelName: "PushSubscription", table }
    });
    const tx = { pushSubscription: { deleteMany: async () => { throw error; } } };
    await assert.rejects(removePushSubscriptions(tx, 1), (cause) => cause === error);
  }
});

test("device revocation and media logout work with push disabled on M17 and M18 schemas", { timeout: 30_000 }, async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function request(path, { token, method = "GET", body, status = 200 } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", Origin: process.env.CLIENT_URL, "X-Chatty-Media": "1",
        ...fixtureHeaders(token) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    assert.equal(response.status, status, `${method} ${path}`);
    return status === 204 ? undefined : fixtureJson(response);
  }

  const credentials = { email: `${randomUUID()}@fixture.test`, password: randomUUID() };
  const { token, user } = await request("/auth/register", {
    method: "POST", body: { ...credentials, name: "Push session fixture" }, status: 201
  });
  const { token: remoteToken } = await request("/auth/login", { method: "POST", body: credentials });
  const current = verifyToken(token);
  const remote = verifyToken(remoteToken);
  const remoteSession = await prisma.activeSession.findUniqueOrThrow({ where: { tokenHash: remote.sessionHash } });
  const [table] = await prisma.$queryRaw`SELECT 1 FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'PushSubscription'`;
  if (table) {
    for (const session of [current, remote]) {
      await prisma.pushSubscription.create({ data: { userId: user.id, endpointHash: session.sessionHash,
        endpoint: "https://push.fixture.test/" + randomUUID(), p256dh: "fixture", auth: "fixture", vapidKeyHash: "fixture",
        sessionHash: session.sessionHash, sessionVersion: session.version, sessionExpires: new Date(session.exp * 1000) } });
    }
  }

  assert.deepEqual(await request("/push/config", { token }), { publicKey: null });
  await request(`/auth/sessions/${remoteSession.id}`, { token, method: "DELETE", status: 204 });
  assert.equal((await request("/auth/me", { token: remoteToken, status: 401 })).code, "INVALID_SESSION");
  if (table) {
    const subscriptions = await prisma.pushSubscription.findMany({ where: { userId: user.id } });
    assert.deepEqual(subscriptions.map(({ sessionHash }) => sessionHash), [current.sessionHash]);
  }

  await request("/media/session", { token, method: "POST", status: 204 });
  await request("/media/session", { token, method: "DELETE", status: 204 });
  assert.equal((await request("/auth/me", { token, status: 401 })).code, "INVALID_SESSION");
  assert.equal((await request("/media/session", { token, method: "DELETE", status: 401 })).code, "INVALID_SESSION");
  if (table) assert.equal(await prisma.pushSubscription.count({ where: { userId: user.id } }), 0);
});
