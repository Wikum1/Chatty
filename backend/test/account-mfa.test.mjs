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
process.env.CHATTY_MFA_ENCRYPTION_KEY = randomBytes(32).toString("base64url");
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { authenticatorCode } = await import("../dist/services/account-totp.js");

test("TOTP matches the RFC 6238 SHA-1 vectors", () => {
  const key = Buffer.from("12345678901234567890");
  const cases = [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"],
    [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]];
  for (const [time, value] of cases) assert.equal(authenticatorCode(key, Math.floor(time / 30), 8), value);
});

test("authenticator setup, recovery codes, replay, session invalidation and login history", { timeout: 30_000 }, async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
  });
  async function api(path, { token, body, method = body ? "POST" : "GET", status = 200, agent = "Release Test Browser" } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth${path}`, {
      method, signal: AbortSignal.timeout(7500), headers: { "Content-Type": "application/json", "User-Agent": agent,
        ...fixtureHeaders(token) }, body: body && JSON.stringify(body)
    });
    assert.equal(response.status, status, path);
    return status === 204 ? null : fixtureJson(response);
  }
  const credentials = { email: `${randomUUID()}@fixture.test`, password: "test password for MFA" };
  const { token, user } = await api("/register", { status: 201, body: { name: "MFA fixture", ...credentials } });
  const mfa = "/security/mfa";
  assert.equal((await api(mfa + "/setup", { token, body: { password: credentials.password }, status: 409 })).code, "EMAIL_VERIFICATION_REQUIRED");
  await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
  const setup = await api(mfa + "/setup", { token, body: { password: credentials.password } });
  assert.equal(setup.recoveryCodes.length, 8);
  assert.equal((await api(mfa, { token })).enabled, false);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...setup.setupKey].map((letter) => alphabet.indexOf(letter).toString(2).padStart(5, "0")).join("");
  const secret = Buffer.from(bits.match(/.{8}/g).map((chunk) => parseInt(chunk, 2)));
  const code = authenticatorCode(secret, Math.floor(Date.now() / 30_000));
  await api(mfa + "/enable", { token, body: { code }, status: 204 });
  await api("/me", { token, status: 401 });
  const db = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.ok(db.mfaSecret && !db.mfaSecret.includes(setup.setupKey));
  assert.equal((await api("/login", { body: credentials, status: 401 })).code, "MFA_REQUIRED");
  assert.equal((await api("/login", { body: { ...credentials, code }, status: 401 })).code, "MFA_INVALID");
  const codes = setup.recoveryCodes;
  const concurrent = await Promise.allSettled([
    api("/login", { body: { ...credentials, code: codes[0] } }),
    api("/login", { body: { ...credentials, code: codes[0] } })
  ]);
  assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
  const active = concurrent.find((result) => result.status === "fulfilled").value;
  assert.ok(concurrent.find((result) => result.status === "rejected").reason.actual === 401);
  assert.equal((await api(mfa, { token: active.token })).enabled, true);
  const signIns = await api("/security/logins", { token: active.token });
  assert.equal(signIns.events.length, 1);
  assert.equal(signIns.events[0].newBrowser, true);
  assert.deepEqual(Object.keys(signIns.events[0]).sort(), ["createdAt", "id", "newBrowser", "userAgent"]);
  await api(mfa + "/disable", { token: active.token, status: 204, body: { password: credentials.password, code: codes[1] } });
  await api("/me", { token: active.token, status: 401 });
  assert.equal(await prisma.mfaRecoveryCode.count({ where: { userId: user.id } }), 0);
  const returned = await api("/login", { body: credentials });
  const history = await api("/security/logins", { token: returned.token });
  assert.equal(history.events.length, 2);
  assert.equal(history.events[0].newBrowser, false);
});
