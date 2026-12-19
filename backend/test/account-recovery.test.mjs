import { fixtureHeaders, fixtureJson } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import jwt from "jsonwebtoken";
import express from "express";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CLIENT_URL = "https://chatty.fixture.test";
process.env.CHATTY_MAIL_API_KEY = "";
process.env.CHATTY_MAIL_FROM = "";
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { createRecoveryRouter } = await import("../dist/routes/recovery.routes.js");
const { createAccountMailer } = await import("../dist/services/account-mail.js");
const { errorHandler } = await import("../dist/middleware/errorHandler.js");

test("email verification and recovery are purpose-bound, private and atomic", { timeout: 25_000 }, async (t) => {
  const messages = [];
  const mailer = createAccountMailer({ CHATTY_MAIL_API_KEY: "synthetic", CHATTY_MAIL_FROM: "fixture@example.test" }, async (url, request) => {
    assert.equal(url, "https://api.resend.com/emails");
    messages.push(JSON.parse(request.body));
    return Response.json({ id: randomUUID() });
  });
  const fixture = express();
  fixture.use("/recovery", express.json(), createRecoveryRouter(mailer));
  fixture.use(errorHandler);
  fixture.use(app);
  const server = createServer(fixture).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { token, json } = {}) {
    return fetch(base + path, { method: json === undefined ? "GET" : "POST", signal: AbortSignal.timeout(8000),
      headers: {
        "Content-Type": "application/json", ...fixtureHeaders(token),
        Origin: process.env.CLIENT_URL, "X-Chatty-Media": "1",
      }, body: json === undefined ? undefined : JSON.stringify(json) });
  }
  const reset = (token, password) => request("/recovery/password/reset", { json: { token, password } });
  const verify = (token) => request("/recovery/email/verify", { json: { token } });
  const requestReset = (email) => request("/recovery/password/request", { json: { email } });
  const credentials = { email: `${randomUUID()}@example.test`, password: "a reliable fixture password" };
  const { user, token } = await fixtureJson(await request("/api/auth/register", { json: { ...credentials, name: "Recovery fixture" } }));
  const legacy = jwt.sign({ userId: user.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
  assert.equal((await request("/api/auth/me", { token: legacy })).status, 401);

  function getToken(email, pathname) {
    assert.equal(email.to, credentials.email);
    const url = new URL(email.text.split("\n")[1]);
    assert.equal(url.origin, process.env.CLIENT_URL);
    assert.equal(url.pathname, pathname);
    assert.equal(url.search, "");
    return new URLSearchParams(url.hash.slice(1)).get("token");
  }

  assert.equal((await request("/api/auth/email/request", { token, json: {} })).status, 503);
  assert.equal((await request("/recovery/email/request", { json: {} })).status, 401);
  assert.equal((await request("/recovery/email/request", { token, json: {} })).status, 202);
  const verification = getToken(messages[0], "/verify-email");
  const hash = createHash("sha256").update(verification).digest("hex");
  assert.equal((await prisma.accountToken.findUnique({ where: { hash } })).purpose, "VERIFY_EMAIL");
  const newPassword = "a different recovery test password";
  assert.equal((await reset(verification, newPassword)).status, 400);
  assert.equal((await verify(verification)).status, 204);
  assert.equal((await verify(verification)).status, 400);
  assert.ok((await (await request("/api/auth/me", { token })).json()).user.emailVerifiedAt);

  const [matching, unknown] = await Promise.all([requestReset(credentials.email), requestReset("unknown@example.test")]);
  assert.equal(matching.status, 202);
  assert.equal(unknown.status, matching.status);
  assert.deepEqual(await unknown.json(), await matching.json());
  for (let attempt = 0; messages.length < 2 && attempt < 50; attempt++) { await new Promise((done) => setTimeout(done, 30)); }
  const tokenToReset = getToken(messages[1], "/reset-password");
  assert.equal((await verify(tokenToReset)).status, 400);
  const first = reset(tokenToReset, newPassword);
  const second = reset(tokenToReset, newPassword);
  assert.deepEqual((await Promise.all([first, second])).map((response) => response.status).sort(), [204, 400]);
  for (const ended of [token, legacy]) assert.equal((await request("/api/auth/me", { token: ended })).status, 401);
  assert.equal((await request("/api/auth/login", { json: credentials })).status, 401);
  const signedIn = await request("/api/auth/login", { json: { ...credentials, password: newPassword } });
  assert.equal(signedIn.status, 200);
  const fresh = await fixtureJson(signedIn);
  assert.equal((await request("/api/auth/me", { token: fresh.token })).status, 200);
  assert.equal(await prisma.accountToken.count({ where: { userId: user.id } }), 0);
});
