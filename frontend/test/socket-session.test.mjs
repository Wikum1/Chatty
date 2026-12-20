import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { Server } from "../../backend/node_modules/socket.io/dist/index.js";
import { prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination.js";
import { proxyRequest } from "next/dist/server/lib/router-utils/proxy-request.js";
import { io } from "socket.io-client";
import configModule from "../next.config.ts";
import { getSocketCredentials, setSessionId } from "../src/lib/api.ts";

test("Socket.IO requests fresh CSRF for its verified cookie session", async (t) => {
  const sessionId = "c".repeat(64);
  setSessionId(sessionId);
  t.after(() => setSessionId(null));
  const globals = { window: new EventTarget() };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const signals = AbortSignal.timeout(3000);
  const csrfToken = "a".repeat(64);
  let result = { csrfToken, sessionId };
  let invalidate = false;
  const fetchSession = t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/api/auth/csrf");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers.get("X-Chatty-Session"), sessionId);
    assert.equal(options.headers.get("Authorization"), null);
    if (invalidate) setSessionId("d".repeat(64));
    return Response.json(result);
  });

  assert.deepEqual(await getSocketCredentials(sessionId, signals), { csrfToken });
  result = { ...result, csrfToken: "b".repeat(64) };
  assert.deepEqual(await getSocketCredentials(sessionId, signals), { csrfToken: result.csrfToken });
  result = { csrfToken };
  await assert.rejects(getSocketCredentials(sessionId, signals), /Could not verify/);
  result = { csrfToken, sessionId };
  invalidate = true;
  await assert.rejects(getSocketCredentials(sessionId, signals), { name: "AbortError" });
  assert.equal(fetchSession.mock.callCount(), 4);
});

test("the same-origin Next.js rewrite proxies polling and WebSocket session headers", async (t) => {
  const upstream = createServer();
  const engine = new Server(upstream);
  engine.on("connection", (socket) => socket.emit("headers", socket.handshake.headers));
  await once(upstream.listen(0, "127.0.0.1"), "listening");
  t.after(() => engine.close());
  const previous = process.env.NEXT_PUBLIC_SOCKET_URL;
  const previousMode = process.env.CHATTY_PROXY_MODE;
  process.env.CHATTY_PROXY_MODE = "next";
  process.env.NEXT_PUBLIC_SOCKET_URL = `http://127.0.0.1:${upstream.address().port}`;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_SOCKET_URL;
    else process.env.NEXT_PUBLIC_SOCKET_URL = previous;
    if (previousMode === undefined) delete process.env.CHATTY_PROXY_MODE;
    else process.env.CHATTY_PROXY_MODE = previousMode;
  });
  const { fallback } = await (configModule.default ?? configModule).rewrites();
  const route = fallback.find(({ source }) => source === "/socket.io");

  function forward(req, res, head) {
    const url = new URL(req.url, "http://localhost");
    assert.equal(url.pathname, route.source);
    const { parsedDestination } = prepareDestination({
      destination: route.destination, params: {}, query: Object.fromEntries(url.searchParams), appendParamsToQuery: true
    });
    return proxyRequest(req, res, parsedDestination, head);
  }

  const frontend = createServer(forward);
  frontend.on("upgrade", forward);
  await once(frontend.listen(0, "127.0.0.1"), "listening");
  t.after(() => frontend.close());
  const origin = `http://127.0.0.1:${frontend.address().port}`;
  for (const transport of ["polling", "websocket"]) {
    const socket = io(origin, {
      transports: [transport], addTrailingSlash: false, forceNew: true, reconnection: false, autoConnect: false,
      extraHeaders: { Origin: origin, Cookie: "chatty_session_dev=fixture" }
    });
    let closed;
    try {
      const incoming = once(socket, "headers", { signal: AbortSignal.timeout(5000) });
      socket.connect();
      const [headers] = await incoming;
      const peer = engine.sockets.sockets.get(socket.id);
      closed = once(peer.conn, "close", { signal: AbortSignal.timeout(5000) });
      assert.equal(headers.cookie, "chatty_session_dev=fixture");
      assert.equal(headers.origin, origin);
    } finally {
      socket.disconnect();
      await closed;
    }
  }
});

test("Caddy mode delegates API and Socket.IO routing while retaining PWA headers", async (t) => {
  const previous = process.env.CHATTY_PROXY_MODE;
  t.after(() => {
    if (previous === undefined) delete process.env.CHATTY_PROXY_MODE;
    else process.env.CHATTY_PROXY_MODE = previous;
  });
  process.env.CHATTY_PROXY_MODE = "caddy";
  const config = configModule.default ?? configModule;
  assert.deepEqual(await config.rewrites(), { fallback: [] });
  const headers = await config.headers();
  assert.ok(headers.find(({ source }) => source === "/sw.js").headers.some(({ key, value }) =>
    key === "Service-Worker-Allowed" && value === "/"));
  assert.ok(headers.find(({ source }) => source === "/chat").headers.some(({ key, value }) =>
    key === "X-Chatty-Public-Shell" && value === "1"));
  process.env.CHATTY_PROXY_MODE = "invalid";
  await assert.rejects(config.rewrites(), /CHATTY_PROXY_MODE/);
});
