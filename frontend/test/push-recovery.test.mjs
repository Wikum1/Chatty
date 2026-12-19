import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { endpointDigest, syncPushDevice } from "../src/lib/push-device.ts";
const { setSessionId } = createRequire(import.meta.url)("../src/lib/api.ts");

const origin = "https://chatty.fixture.test";
const owner = 17;
const id = "4cba72a4-458c-440c-b0c1-4baa9d0ed518";
const preferences = { messages: false, calls: true, previews: false };
const oldEndpoint = `${origin}/old`;
const newEndpoint = `${origin}/new`;
const browserSessionId = "b".repeat(64);

function deviceDatabase(initial) {
  const state = { value: initial };
  return {
    state,
    indexedDB: {
      open() {
        const request = { result: {
          close() {},
          transaction() {
            let aborted = false;
            const transaction = {
              abort() { aborted = true; queueMicrotask(() => transaction.onabort?.()); },
              objectStore() {
                return {
                  get() {
                    const read = { result: state.value };
                    queueMicrotask(() => {
                      read.onsuccess?.();
                      if (!aborted) transaction.oncomplete?.();
                    });
                    return read;
                  },
                  put(value) { state.value = value; },
                  delete() { state.value = undefined; }
                };
              }
            };
            return transaction;
          }
        } };
        queueMicrotask(() => request.onsuccess());
        return request;
      }
    }
  };
}

function browserFixture(t, stored = { owner, id }) {
  const { state, indexedDB } = deviceDatabase(stored);
  const fixture = { state, token: browserSessionId, row: null, current: null, subscribeCount: 0, unsubscribeCount: 0, posted: [] };
  setSessionId(browserSessionId);
  t.after(() => setSessionId(null));
  fixture.makeSubscription = (endpoint) => ({ endpoint,
    options: { applicationServerKey: Uint8Array.of(1).buffer },
    toJSON: () => ({ endpoint, keys: { p256dh: "fixture", auth: "fixture" } }),
    unsubscribe: async () => { fixture.unsubscribeCount++; fixture.current = null; return true; }
  });
  const registration = { active: {}, pushManager: {
    getSubscription: async () => fixture.current,
    subscribe: async () => {
      fixture.subscribeCount++;
      if (fixture.subscribeError) throw fixture.subscribeError;
      fixture.current = fixture.makeSubscription(fixture.replacementEndpoint ?? newEndpoint);
      fixture.onSubscribe?.();
      return fixture.current;
    }
  } };
  const globals = {
    indexedDB,
    window: { indexedDB, isSecureContext: true, dispatchEvent() {} },
    PushManager: class {}, Notification: { permission: "granted" }
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { if (previous) Object.defineProperty(globalThis, name, previous); else delete globalThis[name]; });
  }
  t.mock.getter(globalThis, "navigator", () => ({ onLine: true, serviceWorker: { getRegistration: async () => registration } }));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.get("Authorization"), null);
    assert.equal(options.headers.get("X-Chatty-Session"), browserSessionId);
    assert.equal(options.credentials, "same-origin");
    if (url.endsWith("/auth/csrf")) return Response.json({ csrfToken: "a".repeat(64), sessionId: browserSessionId });
    if (url.endsWith("/push/config")) return Response.json({ publicKey: "AQ" });
    assert.ok(url.endsWith("/push/subscriptions"));
    if (!options.method) return Response.json({ subscriptions: fixture.row ? [fixture.row] : [] });
    assert.equal(options.method, "POST");
    assert.equal(options.headers.get("X-Chatty-CSRF"), "a".repeat(64));
    const request = JSON.parse(options.body);
    fixture.posted.push(request);
    if (fixture.postFailure) return Response.json({ message: "Temporary server failure" }, { status: 503 });
    fixture.row = { id, endpointHash: await endpointDigest(request.endpoint), ...request.preferences };
    return Response.json({ subscription: fixture.row });
  });
  return fixture;
}

test("an authenticated sync saves preferences for previously enrolled browsers", async (t) => {
  const fixture = browserFixture(t);
  fixture.current = fixture.makeSubscription(oldEndpoint);
  fixture.row = { id, endpointHash: await endpointDigest(oldEndpoint), ...preferences };
  assert.deepEqual(await syncPushDevice(owner), fixture.row);
  assert.deepEqual(fixture.state.value, { owner, id, sessionHash: await endpointDigest(fixture.token),
    endpointHash: fixture.row.endpointHash, preferences });
  assert.equal(fixture.posted.length, 0);
});

test("rotation and API failures preserve recovery state and authenticated reconnect reuses the new endpoint", async (t) => {
  const fixture = browserFixture(t);
  const oldHash = await endpointDigest(oldEndpoint);
  fixture.row = { id, endpointHash: oldHash, ...preferences };
  fixture.subscribeError = new Error("Browser rotation failed");
  await assert.rejects(syncPushDevice(owner), /Browser rotation failed/);
  assert.deepEqual(fixture.state.value, { owner, id, sessionHash: await endpointDigest(fixture.token), endpointHash: oldHash,
    preferences, needsSync: true });
  fixture.subscribeError = undefined;
  fixture.postFailure = true;
  await assert.rejects(syncPushDevice(owner), /Temporary server failure/);
  assert.equal(fixture.state.value.needsSync, true);
  fixture.postFailure = false;
  await syncPushDevice(owner);
  assert.equal(fixture.subscribeCount, 2);
  assert.deepEqual(fixture.posted.map(({ endpoint }) => endpoint), [newEndpoint, newEndpoint]);
  assert.deepEqual(fixture.posted[1].preferences, preferences);
  assert.equal(fixture.state.value.needsSync, undefined);
});

test("a pruned server row causes a fresh subscription instead of reusing its stale endpoint", async (t) => {
  const fixture = browserFixture(t, { owner, id, preferences, endpointHash: await endpointDigest(oldEndpoint),
    sessionHash: await endpointDigest(browserSessionId) });
  fixture.current = fixture.makeSubscription(oldEndpoint);
  fixture.replacementEndpoint = oldEndpoint;
  await assert.rejects(syncPushDevice(owner), /browser returned the expired push subscription/);
  assert.equal(fixture.posted.length, 0);
  assert.equal(fixture.state.value.needsSync, true);
  fixture.replacementEndpoint = newEndpoint;
  await syncPushDevice(owner);
  assert.equal(fixture.unsubscribeCount, 2);
  assert.equal(fixture.subscribeCount, 2);
  assert.equal(fixture.posted[0].endpoint, newEndpoint);
  assert.deepEqual(fixture.posted[0].preferences, preferences);
});

test("reauthentication recovers the same owner's push subscription", async (t) => {
  const fixture = browserFixture(t, { owner, id, preferences, sessionHash: await endpointDigest("previous-session") });
  fixture.current = fixture.makeSubscription(oldEndpoint);
  assert.equal(await syncPushDevice(owner + 1), null);
  assert.equal(fixture.posted.length, 0);
  assert.deepEqual(await syncPushDevice(owner), fixture.row);
  assert.equal(fixture.posted[0].endpoint, oldEndpoint);
  assert.equal(fixture.subscribeCount, 0);
});

test("recovery aborts if the account changes during subscription rotation", async (t) => {
  const fixture = browserFixture(t);
  fixture.row = { id, endpointHash: await endpointDigest(oldEndpoint), ...preferences };
  fixture.onSubscribe = () => { setSessionId("d".repeat(64)); };
  await assert.rejects(syncPushDevice(owner), { name: "AbortError" });
  assert.equal(fixture.posted.length, 0);
});

test("the service worker marks an expired subscription for sync and preserves recovery data", async () => {
  const device = { owner, id, preferences, sessionHash: "saved-session", endpointHash: "saved-endpoint" };
  const { indexedDB, state } = deviceDatabase(device);
  const events = new Map();
  const messages = [];
  const self = {
    addEventListener: (name, handler) => events.set(name, handler), location: { origin },
    clients: { matchAll: async () => [{ url: `${origin}/chat`, postMessage: (message) => messages.push(message.type) }] }
  };
  const worker = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  runInContext(worker, createContext({ self, URL, indexedDB }));
  let work;
  const change = events.get("pushsubscriptionchange");
  change({ newSubscription: null, oldSubscription: null, waitUntil: (task) => { work = task; } });
  await work;
  assert.deepEqual({ ...state.value }, { ...device, needsSync: true });
  assert.deepEqual(messages, ["CHATTY_PUSH_SUBSCRIPTION_CHANGED"]);
  state.value = undefined;
  change({ waitUntil: (task) => { work = task; } });
  await work;
  assert.equal(state.value, undefined);
  assert.equal(messages.length, 1);
});
