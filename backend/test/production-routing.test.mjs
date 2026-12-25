import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import HttpProxy from "../../frontend/node_modules/next/dist/compiled/http-proxy/index.js";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

// Isolate all runtime configuration and storage from the developer's .env and database.
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const uploadDir = mkdtempSync(path.join(tmpdir(), "chatty-routing-"));
const origin = "https://chatty.fixture.test";
const host = new URL(origin).host;
Object.assign(process.env, dotenv.parse(readFileSync(new URL("../.env.example", import.meta.url))), {
  NODE_ENV: "production", CLIENT_URL: origin, CHATTY_BIND_HOST: "127.0.0.1", TRUSTED_PROXY: "127.0.0.1",
  DATABASE_URL: "mysql://fixture:fixture@127.0.0.1:1/chatty_routing_fixture",
  JWT_SECRET: randomBytes(48).toString("hex"), CHATTY_UPLOAD_DIR: uploadDir
});
const { config } = await import("../dist/config.js");
const { app } = await import("../dist/app.js");
const { initSocket } = await import("../dist/socket/index.js");
const { prisma } = await import("../dist/prisma.js");
const { signToken, verifyToken } = await import("../dist/utils/jwt.js");
const { csrfToken, setSessionCookie } = await import("../dist/utils/http-session.js");
const { storageRoot } = await import("../dist/services/attachment-storage.js");

test("Caddy configuration uses HTTPS, exact API/socket paths and private upstreams", () => {
  const caddy = readFileSync(new URL("../../Caddyfile", import.meta.url), "utf8");
  assert.match(caddy, /^https:\/\/\{\$CHATTY_PUBLIC_HOST\} \{/m);
  assert.match(caddy, /@backend path \/api \/api\/\* \/socket\.io \/socket\.io\/\*/);
  assert.match(caddy, /@internal path \/health \/health\/\* \/ready \/ready\/\* \/uploads \/uploads\/\*/);
  assert.match(caddy, /handle @internal\s*\{\s*respond 404/);
  assert.match(caddy, /handle @backend\s*\{[\s\S]*?rewrite \/socket\.io \/socket\.io\/\s*reverse_proxy 127\.0\.0\.1:5000/);
  assert.match(caddy, /handle \{\s*reverse_proxy 127\.0\.0\.1:3000/);
  assert.match(caddy, /Strict-Transport-Security "max-age=31536000"/);
  assert.match(caddy, /header_up -Forwarded/);
  assert.doesNotMatch(caddy, /\b(?:trusted_proxies|tls_insecure_skip_verify|file_server|handle_path)\b/);
});

function getResponse(base, pathname, headers = {}, method = "GET", body) {
  return new Promise((resolve, reject) => {
    const req = request(new URL(pathname, base), { headers, method, timeout: 5000 }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Fixture request timed out")));
    req.end(body);
  });
}

test("loopback production API and Socket.IO enforce forwarded HTTPS, origin, cookie and CSRF", { timeout: 30000 }, async (t) => {
  const resolved = await realpath(config.uploadDir);
  assert.equal(path.relative(resolved, config.uploadDir), "", "Runtime and configuration canonical paths must match");
  assert.equal((await lstat(resolved)).isDirectory(), true);
  await storageRoot();
  // Prisma operations are fixture responses throughout this test.
  prisma.$queryRaw = async () => [{ id: 1 }];
  prisma.activeSession.findUnique = async () => ({ id: 1 });
  prisma.operationalState.findUnique = async () => null;
  prisma.user.updateMany = async () => ({ count: 0 });
  const contents = Buffer.from("fixture media bytes");
  let attachment;
  prisma.attachment.create = async ({ data }) => {
    attachment = { ...data, id: "fixture-attachment" };
    return { id: attachment.id, fileName: data.fileName, mimeType: data.mimeType, size: data.size, kind: data.kind };
  };
  prisma.$transaction = async (action) => action(prisma);
  prisma.message.findFirst = async ({ where }) => where.id === 1 && where.chat.members.some.userId === 1
    ? { attachment }
    : null;

  const server = createServer(app);
  const handleReset = (error) => { if (error.code !== "ECONNRESET") throw error; };
  server.on("connection", (socket) => socket.on("error", handleReset));
  const hub = initSocket(server);
  const sockets = [];
  await once(server.listen(0, config.bindHost), "listening");
  assert.equal(server.address().address, "127.0.0.1");
  const backend = `http://127.0.0.1:${server.address().port}`;

  // Exercise real HTTP and upgrade traffic with the documented Caddy header/path
  // contract on a local HTTP fixture. This does not start Caddy or terminate TLS.
  const proxy = HttpProxy.createProxyServer({ target: backend, changeOrigin: false, ws: true });
  proxy.on("error", (_error, _req, res) => res.destroy());
  function forward(req) {
    // The fixture connects to a loopback URL instead of a DNS/TLS site.
    // Represent the public authority that Caddy would preserve.
    req.headers.host = host;
    req.headers["x-forwarded-for"] = req.socket.remoteAddress;
    req.headers["x-forwarded-proto"] = "https";
    req.headers["x-forwarded-host"] = req.headers.host;
    delete req.headers.forwarded;
    if (req.url.split("?")[0] === "/socket.io") req.url = req.url.replace("/socket.io", "/socket.io/");
  }
  const gateway = createServer((req, res) => {
    forward(req);
    proxy.web(req, res);
  });
  gateway.on("connection", (socket) => socket.on("error", handleReset));
  gateway.on("upgrade", (req, socket, head) => {
    forward(req);
    proxy.ws(req, socket, head);
  });
  t.after(async () => {
    for (const socket of sockets) socket.disconnect();
    await hub.drainCalls();
    await hub.close();
    await hub.drainPresence();
    await new Promise((resolve) => gateway.close(resolve));
    await prisma.$disconnect();
    rmSync(uploadDir, { recursive: true, force: true });
  });
  await once(gateway.listen(0, "127.0.0.1"), "listening");
  const publicFixture = `http://127.0.0.1:${gateway.address().port}`;

  const token = signToken({ userId: 1, version: 0 });
  const session = verifyToken(token);
  let cookie;
  setSessionCookie({ get: () => origin }, { cookie(name, value, options) {
    assert.equal(name, "__Host-chatty_session");
    assert.equal(options.httpOnly, true);
    assert.equal(options.secure, true);
    assert.equal(options.sameSite, "lax");
    assert.equal(options.path, "/");
    cookie = name + "=" + value;
  } }, token, session);
  const csrf = csrfToken(session);
  const headers = { Host: host, Origin: origin, Cookie: cookie };
  const validForwarded = { ...headers, "X-Forwarded-For": "192.0.2.7", "X-Forwarded-Host": host, "X-Forwarded-Proto": "https" };

  assert.equal((await getResponse(backend, "/health")).status, 200);
  for (const invalid of [headers, { ...validForwarded, "X-Forwarded-Proto": "http" },
    { ...validForwarded, "X-Forwarded-For": "192.0.2.7, 127.0.0.1" },
    { ...validForwarded, "X-Forwarded-For": "malformed" },
    { ...validForwarded, "X-Forwarded-Host": "other.fixture.test" },
    { ...validForwarded, Host: "other.fixture.test" }]) {
    const rejected = await getResponse(backend, "/api/auth/csrf", invalid);
    assert.equal(rejected.status, 403);
    assert.equal(JSON.parse(rejected.body).code, "INVALID_PROXY");
  }
  const trust = app.get("trust proxy fn");
  assert.equal(trust("127.0.0.1", 0), true);
  assert.equal(trust("127.0.0.1", 1), false);
  assert.equal(trust("192.0.2.7", 0), false);

  const absentOrigin = { Host: host, Cookie: cookie };
  const verified = await getResponse(publicFixture, "/api/auth/csrf", {
    ...absentOrigin, "X-Forwarded-For": "192.0.2.7", "X-Forwarded-Proto": "http", "X-Forwarded-Host": "other.fixture.test"
  });
  assert.equal(verified.status, 200);
  assert.ok(JSON.parse(verified.body).csrfToken === csrf);
  assert.match(verified.headers["cache-control"], /private, no-store/);
  const rejected = await getResponse(publicFixture, "/api/auth/csrf", { ...headers, Origin: "https://other.fixture.test" });
  assert.equal(rejected.status, 403);
  assert.equal(JSON.parse(rejected.body).code, "INVALID_ORIGIN");
  const push = await getResponse(publicFixture, "/api/push/config", headers);
  assert.equal(push.status, 200);
  assert.equal(JSON.parse(push.body).publicKey, null);
  const ice = await getResponse(publicFixture, "/api/calls/ice", headers);
  assert.equal(ice.status, 200);
  assert.ok(Array.isArray(JSON.parse(ice.body).iceServers));

  const uploadBody = JSON.stringify({
    dataUrl: "data:text/plain;base64," + contents.toString("base64"),
    fileName: "fixture.txt", mimeType: "text/plain", kind: "document"
  });
  const uploadHeaders = { ...headers, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(uploadBody) };
  const blockedUpload = await getResponse(publicFixture, "/api/uploads", uploadHeaders, "POST", uploadBody);
  assert.equal(blockedUpload.status, 403);
  const uploaded = await getResponse(publicFixture, "/api/uploads",
    { ...uploadHeaders, "X-Chatty-CSRF": csrf }, "POST", uploadBody);
  assert.equal(uploaded.status, 201, uploaded.body);
  assert.equal(JSON.parse(uploaded.body).file.size, contents.length);

  const mediaHeaders = { ...headers, "X-Chatty-Media": "1" };
  for (const invalid of [{ ...mediaHeaders }, { ...mediaHeaders, "X-Chatty-CSRF": "a".repeat(64) }]) {
    const result = await getResponse(publicFixture, "/api/media/session", invalid, "POST");
    assert.equal(result.status, 403);
    assert.equal(JSON.parse(result.body).code, "INVALID_CSRF");
  }
  const media = await getResponse(publicFixture, "/api/media/session", { ...mediaHeaders, "X-Chatty-CSRF": csrf }, "POST");
  assert.equal(media.status, 204);
  const mediaCookie = media.headers["set-cookie"][0];
  assert.match(mediaCookie, /; Path=\/api\/media/);
  assert.match(mediaCookie, /; HttpOnly/);
  assert.match(mediaCookie, /; Secure/);
  assert.match(mediaCookie, /; SameSite=Strict/);
  const pair = mediaCookie.split(";")[0];
  assert.equal((await getResponse(publicFixture, "/api/media/messages/1", { Host: host, Cookie: pair })).status, 401);
  const range = await getResponse(publicFixture, "/api/media/messages/1", { Host: host, Cookie: cookie + "; " + pair, Range: "bytes=1-3" });
  assert.equal(range.status, 206);
  assert.equal(range.body, contents.subarray(1, 4).toString());
  assert.match(range.headers["cache-control"], /private, no-store/);
  assert.equal(range.headers["content-security-policy"], "sandbox");
  assert.equal(range.headers["content-range"], `bytes 1-3/${contents.length}`);

  const polling = "/socket.io/?EIO=4&transport=polling";
  assert.equal((await getResponse(backend, polling, headers)).status, 400);
  assert.equal((await getResponse(publicFixture, polling, { Host: host, "Sec-Fetch-Site": "cross-site" })).status, 400);
  assert.equal((await getResponse(publicFixture, polling, { Host: host, "Sec-Fetch-Site": "same-origin" })).status, 200);

  function socketFor(extraHeaders, auth, transports, target = publicFixture) {
    const socket = connect(target, {
      autoConnect: false, forceNew: true, reconnection: false, addTrailingSlash: target === backend,
      extraHeaders, auth, transports
    });
    sockets.push(socket);
    return socket;
  }
  for (const transport of ["polling", "websocket"]) {
    for (const [extra, auth] of [[{ ...headers, Origin: "https://other.fixture.test" }, { csrfToken: csrf }],
      [headers, { csrfToken: "a".repeat(64) }], [headers, {}]]) {
      const socket = socketFor(extra, auth, [transport]);
      const denied = once(socket, "connect_error", { signal: AbortSignal.timeout(5000) });
      socket.connect();
      await denied;
      assert.equal(socket.connected, false);
      socket.disconnect();
    }
  }
  const directSocket = socketFor(headers, { csrfToken: csrf }, ["websocket"], backend);
  const directDenied = once(directSocket, "connect_error", { signal: AbortSignal.timeout(5000) });
  directSocket.connect();
  await directDenied;
  directSocket.disconnect();

  const socket = socketFor(headers, { csrfToken: csrf }, ["polling", "websocket"]);
  const connected = once(socket, "connect", { signal: AbortSignal.timeout(5000) });
  socket.connect();
  const upgraded = once(socket.io.engine, "upgrade", { signal: AbortSignal.timeout(5000) });
  await Promise.all([connected, upgraded]);
  assert.equal(socket.connected, true);
  assert.equal(socket.io.engine.transport.name, "websocket");
});
