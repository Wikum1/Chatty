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

test("unique usernames and contact requests enforce privacy and mutual consent", { timeout: 25_000 }, async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
  });
  async function api(path, { token, body, method = body ? "POST" : "GET", status = 200 } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, signal: AbortSignal.timeout(7500), headers: { "Content-Type": "application/json", ...fixtureHeaders(token) },
      body: body && JSON.stringify(body)
    });
    assert.equal(response.status, status, path);
    return status === 204 ? null : fixtureJson(response);
  }
  const account = (name) => api("/auth/register", { body: { name, email: randomUUID() + "@fixture.test", password: randomUUID() }, status: 201 });
  const [alice, bob, outsider] = await Promise.all(["Alice", "Bob", "Outsider"].map(account));
  const name = "test_" + randomUUID().slice(0, 8);
  const nameForm = { username: name.toUpperCase() };
  const profile = await api("/users/profile", { token: alice.token, method: "PATCH", body: nameForm });
  assert.equal(profile.user.username, name);
  await api("/users/profile", { token: bob.token, method: "PATCH", body: { username: name }, status: 409 });
  await api("/users/profile", { token: bob.token, method: "PATCH", body: { username: "bad!name" }, status: 400 });
  const search = "/users/search?q=" + encodeURIComponent("@" + name.toUpperCase());
  const users = (await api(search, { token: bob.token })).users;
  assert.equal(users[0].id, alice.user.id);
  assert.equal(users[0].email, undefined);

  const contacts = (token) => api("/contacts", { token });
  const alicePath = "/contacts/" + alice.user.id;
  const bobPath = "/contacts/" + bob.user.id;
  await api("/users/preferences", { token: alice.token, method: "PATCH", body: { discoverable: false } });
  assert.deepEqual((await api(search, { token: bob.token })).users, []);
  await api(alicePath, { token: bob.token, body: {}, status: 404 });
  await api(bobPath, { token: alice.token, body: {}, status: 202 });
  await api(bobPath, { token: alice.token, method: "PATCH", body: { action: "accept" }, status: 404 });
  assert.equal((await contacts(bob.token)).entries[0].outgoing, false);
  assert.deepEqual((await contacts(outsider.token)).entries, []);
  await api(alicePath, { token: bob.token, method: "PATCH", body: { action: "decline" } });
  await api(bobPath, { token: alice.token, body: {}, status: 409 });
  assert.deepEqual((await contacts(bob.token)).entries, []);
  await prisma.contactLink.updateMany({ where: { lowerUserId: Math.min(alice.user.id, bob.user.id), higherUserId: Math.max(alice.user.id, bob.user.id) },
    data: { updatedAt: new Date(0) } });
  await api(bobPath, { token: alice.token, body: {}, status: 202 });
  await api(alicePath, { token: bob.token, method: "PATCH", body: { action: "accept" } });
  assert.equal((await contacts(alice.token)).entries[0].state, "ACCEPTED");
  await api("/users/block/" + alice.user.id, { token: bob.token, body: {} });
  assert.deepEqual((await contacts(alice.token)).entries, []);
  await api(bobPath, { token: alice.token, body: {}, status: 403 });
});
