import assert from "node:assert/strict";
import test from "node:test";
import { DELETE, GET } from "../src/app/api/media/[...segments]/route.ts";

test("media proxy forwards session credentials, CSRF and clearing cookies", async (t) => {
  const original = process.env.CHATTY_API_URL;
  const previousMode = process.env.CHATTY_PROXY_MODE;
  process.env.CHATTY_PROXY_MODE = "next";
  process.env.CHATTY_API_URL = "http://127.0.0.1:5000/api";
  t.after(() => {
    if (original === undefined) delete process.env.CHATTY_API_URL;
    else process.env.CHATTY_API_URL = original;
    if (previousMode === undefined) delete process.env.CHATTY_PROXY_MODE;
    else process.env.CHATTY_PROXY_MODE = previousMode;
  });
  const cookie = "chatty_media=fixture; __Host-chatty_session=fixture-jwt";
  const clear = "__Host-chatty_session=; Path=/; HttpOnly; Secure; SameSite=Lax";
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    return options.method === "DELETE" ? new Response(null, { status: 204, headers: { "Set-Cookie": clear } }) :
      new Response("partial", { status: 206, headers: { "Content-Range": "bytes 0-6/20" } });
  });
  const origin = "https://chatty.fixture.test";
  const retired = await DELETE(new Request(origin + "/api/media/session", { method: "DELETE",
    headers: { Authorization: "Bearer fixture-jwt", Origin: origin, Cookie: cookie }
  }), { params: Promise.resolve({ segments: ["session"] }) });
  assert.equal(retired.status, 403);
  assert.equal((await retired.json()).code, "REAUTH_REQUIRED");
  assert.equal(requests.length, 0);
  const ended = await DELETE(new Request(origin + "/api/media/session", { method: "DELETE", headers: {
    Origin: origin, Cookie: "unrelated=hidden; " + cookie,
    "X-Chatty-CSRF": "csrf-fixture", "X-Chatty-Media": "1", "X-Chatty-Session": "session-fixture"
  } }), { params: Promise.resolve({ segments: ["session"] }) });
  assert.equal(ended.status, 204);
  assert.deepEqual(ended.headers.getSetCookie(), [clear]);
  assert.equal(requests[0].url, "http://127.0.0.1:5000/api/media/session");
  assert.equal(requests[0].options.headers.get("cookie"), cookie);
  assert.equal(requests[0].options.headers.get("origin"), origin);
  assert.equal(requests[0].options.headers.get("x-chatty-csrf"), "csrf-fixture");
  assert.equal(requests[0].options.headers.get("authorization"), null);
  assert.equal(requests[0].options.headers.get("x-chatty-session"), "session-fixture");

  const partial = await GET(new Request(origin + "/api/media/messages/1", { headers: { Cookie: cookie, Origin: origin, Range: "bytes=0-6" } }),
    { params: Promise.resolve({ segments: ["messages", "1"] }) });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("content-range"), "bytes 0-6/20");
  assert.equal(requests[1].options.headers.get("cookie"), cookie);
  assert.equal(requests[1].options.headers.get("origin"), origin);
  assert.equal(requests[1].options.headers.get("range"), "bytes=0-6");
});

test("Caddy mode has no second media proxy in Next.js", async (t) => {
  const previous = process.env.CHATTY_PROXY_MODE;
  process.env.CHATTY_PROXY_MODE = "caddy";
  t.after(() => {
    if (previous === undefined) delete process.env.CHATTY_PROXY_MODE;
    else process.env.CHATTY_PROXY_MODE = previous;
  });
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected upstream request"); });
  const reply = await GET(new Request("https://chatty.fixture.test/api/media/messages/1"), {
    params: Promise.resolve({ segments: ["messages", "1"] })
  });
  assert.equal(reply.status, 404);
  assert.equal(reply.headers.get("cache-control"), "private, no-store");
  assert.equal(fetch.mock.callCount(), 0);
});
