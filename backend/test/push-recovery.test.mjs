import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import webPush from "web-push";
import { prisma } from "../src/prisma.ts";
import { createPushDelivery, queuePush } from "../src/services/web-push.ts";

const config = { subject: "mailto:push@fixture.test", publicKey: "fixture", privateKey: "fixture", keyHash: "fixture" };

function mockDelivery(t, count, transmit) {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const expires = now + 120_000;
  const targets = Array.from({ length: count }, (_, index) => {
    const id = String(index + 1).padStart(3, "0");
    return { id, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, endpointHash: `hash-${id}`,
      sessionHash: `session-${id}`, updatedAt: new Date(now), sessionExpires: new Date(expires), sessionVersion: 1, previews: true };
  });
  const pages = [];
  const removed = [];
  const pauses = [];
  const warnings = [];
  const revoked = new Set();
  let visible = true;
  let content = "Fixture";
  function mockDelegate(delegate, method, replacement) {
    const original = delegate[method];
    assert.equal(typeof original, "function");
    delegate[method] = replacement;
    t.after(() => { delegate[method] = original; });
  }
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  mockDelegate(prisma.message, "findFirst", async () => visible ? { id: 1, senderId: 7, type: "TEXT", content,
    expiresAt: null, createdAt: new Date(expires - 120_000) } : null);
  mockDelegate(prisma.pushSubscription, "findMany", async ({ where, take, orderBy }) => {
    assert.deepEqual(orderBy, { id: "asc" });
    pages.push(where.id?.gt);
    return targets.filter(({ id }) => !where.id || id > where.id.gt).slice(0, take);
  });
  mockDelegate(prisma.pushSubscription, "findFirst", async () => ({ id: "active" }));
  mockDelegate(prisma.revokedSession, "findUnique", async ({ where }) => revoked.has(where.tokenHash) ? {} : null);
  mockDelegate(prisma.pushSubscription, "deleteMany", async ({ where }) => { removed.push(where); return { count: 1 }; });
  const delivery = createPushDelivery(config, transmit, async (ms) => { pauses.push(ms); now += ms; });
  return { delivery, removed, pages, targets, pauses, warnings, revoked,
    hide: () => { visible = false; }, edit: (text) => { content = text; } };
}

test("delivery pages beyond 120 devices and retries after healthy devices have had a first attempt", async (t) => {
  const delivered = [];
  const ttls = [];
  const fixture = mockDelivery(t, 127, async ({ endpoint }, _payload, { TTL }) => {
    const id = endpoint.split("/").at(-1);
    if (id === "001") {
      ttls.push(TTL);
      if (ttls.length === 1) throw { statusCode: 429, headers: { "retry-after": "3" } };
      if (ttls.length === 2) throw new Error("Socket timeout");
    }
    delivered.push(id);
  });
  await fixture.delivery.message(21, 1);
  assert.deepEqual(fixture.pages, [undefined, "120"]);
  assert.equal(new Set(delivered).size, 127);
  assert.equal(delivered.at(-1), "001");
  assert.equal(fixture.pauses[0], 3000);
  assert.ok(fixture.pauses[1] >= 1000 && fixture.pauses[1] < 1125);
  assert.ok(ttls[0] > ttls[1] && ttls[1] > ttls[2]);
  assert.deepEqual(fixture.warnings, []);
});

test("permanent responses are never retried and 404/410 cleanup matches the attempted registration", async (t) => {
  const attempted = [];
  const fixture = mockDelivery(t, 3, async ({ endpoint }) => {
    const id = Number(endpoint.split("/").at(-1));
    attempted.push(id);
    throw { statusCode: [404, 410, 403][id - 1] };
  });
  await fixture.delivery.message(21, 1);
  assert.deepEqual(attempted.sort(), [1, 2, 3]);
  assert.deepEqual(fixture.removed.sort((a, b) => a.id.localeCompare(b.id)), fixture.targets.slice(0, 2).map(
    ({ id, endpointHash, sessionHash, updatedAt }) => ({ id, endpointHash, sessionHash, updatedAt })));
  assert.equal(fixture.warnings[0][1].failed, 1);
});

test("retry attempts stop at the limit and never wait past the notification lifetime", async (t) => {
  let attempted = 0;
  let retryHeader = {};
  const fixture = mockDelivery(t, 1, async () => { attempted++; throw { statusCode: 503, headers: retryHeader }; });
  await fixture.delivery.message(21, 1);
  assert.equal(attempted, 3);
  assert.equal(fixture.warnings[0][1].failed, 1);
  retryHeader = { "retry-after": new Date(Date.now() + 30_000).toUTCString() };
  await fixture.delivery.call(21, 7, [17], "fixture-call", Date.now() + 8000);
  assert.equal(attempted, 4);
  assert.equal(fixture.pauses.length, 2);
});

test("relay retries preserve the topic and refresh an edited preview", async (t) => {
  const topics = [];
  const previews = [];
  const fixture = mockDelivery(t, 1, async (_target, payload, { topic }) => {
    topics.push(topic);
    previews.push(JSON.parse(payload).body);
    if (topics.length === 1) {
      fixture.edit("Edited fixture");
      throw { statusCode: 502 };
    }
  });
  await fixture.delivery.message(21, 1);
  await fixture.delivery.message(21, 2);
  assert.equal(topics.length, 3);
  assert.equal(topics[0], topics[1]);
  assert.notEqual(topics[1], topics[2]);
  assert.deepEqual(previews, ["Fixture", "Edited fixture", "Edited fixture"]);
});

test("retry rechecks revocation and message visibility", async (t) => {
  const attempted = [];
  const fixture = mockDelivery(t, 2, async ({ endpoint }) => {
    attempted.push(endpoint);
    fixture.revoked.add("session-001");
    fixture.hide();
    throw { code: "ECONNRESET" };
  });
  await fixture.delivery.message(21, 1);
  assert.equal(attempted.length, 2);
  assert.equal(fixture.warnings.length, 0);
});

test("a saturated queue reports rejected jobs and still drains accepted work", async (t) => {
  const keys = webPush.generateVAPIDKeys();
  for (const [key, value] of Object.entries({ CHATTY_VAPID_SUBJECT: config.subject,
    CHATTY_VAPID_PUBLIC_KEY: keys.publicKey, CHATTY_VAPID_PRIVATE_KEY: keys.privateKey })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const warnings = [];
  t.mock.method(console, "warn", (...args) => warnings.push(args));
  const gate = Promise.withResolvers();
  let finished = 0;
  try {
    const accepted = Array.from({ length: 75 }, () => queuePush(async () => { await gate.promise; finished++; }));
    assert.deepEqual(accepted.filter((value) => !value), [false, false]);
    assert.match(warnings[0][0], /queue is full/);
  } finally { gate.resolve(); }
  await setImmediate();
  assert.equal(finished, 73);
  assert.deepEqual(warnings[1][1], { rejectedAtCapacity: 2 });
});
