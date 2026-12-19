import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";
import jwt from "jsonwebtoken";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid/");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
const origin = "https://chatty.fixture.test";
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CLIENT_URL = origin;

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const event = (target, name) => once(target, name, { signal: AbortSignal.timeout(5000) });

test("Cookie-only sessions enforce HTTP and Socket.IO security, reconnect and logout", { timeout: 30000 }, async (t) => {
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
  server.listen(0, "127.0.0.1");
  await event(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { body, method = "GET", headers, status = 200 } = {}) {
    const result = await fetch(base + path, {
      method, headers: { ...headers, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000)
    });
    assert.equal(result.status, status, path);
    return result;
  }

  const credentials = { email: `${randomUUID()}@fixture.test`, password: randomUUID() };
  const registration = { ...credentials, name: "Socket session fixture" };
  await request("/api/auth/register", { method: "POST", body: registration, status: 403 });
  const registered = await (await request("/api/auth/register", {
    method: "POST", headers: { Origin: origin }, body: registration, status: 201
  })).json();
  assert.equal(registered.token, undefined);
  const legacy = jwt.sign({ userId: registered.user.id, version: 0 }, process.env.JWT_SECRET,
    { issuer: "chatty", audience: "chatty-api", jwtid: randomUUID(), expiresIn: "10m" });
  async function signIn() {
    const response = await request("/api/auth/login", { method: "POST", body: credentials, headers: { Origin: origin } });
    const [raw] = response.headers.getSetCookie();
    for (const attribute of [/; Path=\//, /; HttpOnly/, /; Secure/, /; SameSite=Lax/]) assert.match(raw, attribute);
    const cookie = raw.split(";")[0];
    const login = await response.json();
    assert.equal(login.token, undefined);
    const { csrfToken, sessionId } = await (await request("/api/auth/csrf", { headers: { Cookie: cookie } })).json();
    assert.equal(sessionId, login.sessionId);
    return { cookie, sessionId, csrfToken };
  }
  const first = await signIn();
  const second = await signIn();
  await request("/api/auth/csrf", { headers: { Cookie: first.cookie, Origin: "https://other.fixture.test" }, status: 403 });
  await request("/api/auth/me", { headers: { Authorization: `Bearer ${legacy}` }, status: 403 });
  await request("/api/auth/me", { headers: { Cookie: `__Host-chatty_session=${legacy}` }, status: 401 });
  await request("/api/auth/me", { headers: { Cookie: first.cookie, "X-Chatty-Session": second.sessionId }, status: 401 });
  await request("/api/auth/me", { headers: { Cookie: first.cookie, "X-Chatty-Session": first.sessionId } });

  const trusted = { Origin: origin, Cookie: first.cookie };
  async function openSocket(auth, { headers = trusted, transports = ["websocket"], accept = true, reconnection = false } = {}) {
    const socket = connect(base, {
      auth, extraHeaders: headers, transports, reconnection, reconnectionDelay: 50, forceNew: true, autoConnect: false
    });
    sockets.push(socket);
    const ready = event(socket, accept ? "connect" : "connect_error");
    socket.connect();
    await ready;
    assert.equal(socket.connected, accept);
    return socket;
  }

  const failure = { accept: false };
  await openSocket({}, failure);
  await openSocket({ csrfToken: second.csrfToken }, failure);
  await openSocket({ token: legacy, csrfToken: first.csrfToken }, failure);
  const cookieName = first.cookie.split("=")[0];
  for (const invalid of [cookieName, `${cookieName}=`, `${cookieName}=invalid`, `${first.cookie}; ${second.cookie}`]) {
    await openSocket({ token: legacy, csrfToken: first.csrfToken }, {
      ...failure, headers: { ...trusted, Cookie: invalid }
    });
  }
  for (const transport of ["polling", "websocket"]) {
    for (const badOrigin of ["https://other.fixture.test", "null", undefined]) {
      await openSocket({ csrfToken: first.csrfToken }, {
        ...failure, transports: [transport], headers: { Cookie: first.cookie, ...(badOrigin && { Origin: badOrigin }) }
      });
    }
  }
  await openSocket({ token: legacy }, { ...failure, headers: { Origin: origin } });
  await openSocket({ csrfToken: first.csrfToken }, { ...failure, headers: { Origin: origin, Cookie: `__Host-chatty_session=${legacy}` } });

  const pollingUrl = "/socket.io/?EIO=4&transport=polling";
  await request(pollingUrl, { headers: { Cookie: first.cookie, "Sec-Fetch-Site": "cross-site" }, status: 400 });
  const poll = await request(pollingUrl, { headers: { Cookie: first.cookie, "Sec-Fetch-Site": "same-origin" } });
  const { sid } = JSON.parse((await poll.text()).slice(1));
  await request(`${pollingUrl}&sid=${sid}`, { headers: { ...trusted, Origin: "null" }, status: 400 });
  const pollingSocket = await openSocket({ csrfToken: first.csrfToken }, { transports: ["polling"] });
  pollingSocket.disconnect();

  let handshakes = 0;
  const socket = await openSocket((callback) => {
    handshakes++;
    callback({ csrfToken: first.csrfToken });
  }, { reconnection: true });
  const initialId = socket.id;
  const reconnected = event(socket, "connect");
  socket.io.engine.close();
  await reconnected;
  assert.notEqual(socket.id, initialId);
  assert.equal(handshakes, 2);

  for (const headers of [{ Cookie: first.cookie, "X-Chatty-CSRF": first.csrfToken }, trusted,
    { ...trusted, "X-Chatty-CSRF": second.csrfToken }]) {
    await request("/api/auth/logout", { method: "POST", headers, status: 403 });
  }
  const disconnected = event(socket, "disconnect");
  await request("/api/auth/logout", {
    method: "POST", headers: { ...trusted, "X-Chatty-CSRF": first.csrfToken }, status: 204
  });
  assert.equal((await disconnected)[0], "io server disconnect");
  await openSocket({ csrfToken: first.csrfToken }, failure);
  await openSocket({ token: legacy, csrfToken: first.csrfToken }, failure);
  await openSocket({ csrfToken: second.csrfToken }, { headers: { ...trusted, Cookie: second.cookie } });
});
