import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid/");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
const origin = "https://chatty.fixture.test";
process.env.CLIENT_URL = origin;
process.env.CHATTY_VAPID_SUBJECT = "";
process.env.CHATTY_VAPID_PUBLIC_KEY = "";
process.env.CHATTY_VAPID_PRIVATE_KEY = "";

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");

test("HTTP cookie sessions enforce origin, CSRF and protected media revocation", async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });
  await once(server, "listening");

  async function request(path, { method = "GET", body, cookie, bearer, source, csrf, browser, media, status = 200 } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }),
        ...(bearer && { Authorization: `Bearer ${bearer}` }), ...(source && { Origin: source }),
        ...(csrf && { "X-Chatty-CSRF": csrf }), ...(media && { "X-Chatty-Media": "1" }),
        ...(browser && { "Sec-Fetch-Site": "same-origin" }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    assert.equal(response.status, status, `${method} ${path}`);
    const cookies = response.headers.getSetCookie();
    return { cookies, json: status === 204 ? null : await response.json() };
  }

  const credentials = { email: `${randomUUID()}@fixture.test`, password: randomUUID() };
  const registration = { name: "HTTP session fixture", ...credentials };
  await request("/auth/register", { method: "POST", body: registration, browser: true, status: 403 });
  await request("/auth/register", { method: "POST", body: registration, source: `${origin}.invalid`, status: 403 });
  await request("/auth/register", { method: "POST", body: registration, status: 403 });
  await request("/auth/register", { method: "POST", body: registration, source: origin, status: 201 });
  await request("/auth/login", { method: "POST", body: credentials, source: "null", status: 403 });

  async function signIn() {
    const login = await request("/auth/login", { method: "POST", body: credentials, source: origin });
    const [value] = login.cookies;
    assert.match(value, /^__Host-chatty_session=/);
    for (const flag of [/; Path=\//, /; HttpOnly/, /; Secure/, /; SameSite=Lax/, /; Expires=/]) assert.match(value, flag);
    assert.doesNotMatch(value, /; Domain=/i);
    const cookie = value.split(";")[0];
    const { json } = await request("/auth/csrf", { cookie });
    assert.match(json.csrfToken, /^[a-f0-9]{64}$/);
    assert.equal(login.json.token, undefined);
    assert.equal(json.sessionId, login.json.sessionId);
    return { cookie, csrf: json.csrfToken };
  }

  const first = await signIn();
  const second = await signIn();
  await request("/auth/me", { cookie: first.cookie });
  const rejected = await request("/auth/me", { bearer: first.cookie.split("=")[1], status: 403 });
  assert.equal(rejected.json.code, "REAUTH_REQUIRED");
  await request("/auth/me", { cookie: first.cookie, bearer: first.cookie.split("=")[1], status: 403 });
  const logout = { method: "POST", cookie: first.cookie, status: 403 };
  await request("/auth/logout", { ...logout, csrf: first.csrf });
  await request("/auth/logout", { ...logout, source: "https://other.fixture.test", csrf: first.csrf });
  await request("/auth/logout", { ...logout, source: origin });
  await request("/auth/logout", { ...logout, source: origin, csrf: second.csrf });

  const media = await request("/media/session", { ...first, method: "POST", source: origin, media: true, status: 204 });
  const mediaCookie = media.cookies[0].split(";")[0];
  const cookies = `${first.cookie}; ${mediaCookie}`;
  await request("/media/messages/2147483647", { cookie: cookies, status: 404 });
  await request("/media/messages/2147483647", { cookie: mediaCookie, status: 401 });
  await request("/media/messages/2147483647", { cookie: `${second.cookie}; ${mediaCookie}`, status: 401 });
  const ended = await request("/media/session", { ...first, cookie: cookies, source: origin, media: true, method: "DELETE", status: 204 });
  assert.ok(ended.cookies.some((value) => value.startsWith("__Host-chatty_session=;") && value.includes("HttpOnly")));
  assert.ok(ended.cookies.some((value) => value.startsWith("chatty_media=;")));
  await request("/auth/me", { cookie: first.cookie, status: 401 });
  await request("/media/messages/2147483647", { cookie: mediaCookie, status: 401 });
  await request("/auth/me", { cookie: second.cookie });
  const loggedOut = await request("/auth/logout", { cookie: second.cookie, csrf: second.csrf, source: origin, method: "POST", status: 204 });
  assert.ok(loggedOut.cookies.some((value) => value.startsWith("__Host-chatty_session=;")));
});
