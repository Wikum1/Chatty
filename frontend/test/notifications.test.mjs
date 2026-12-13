import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { showMessageNotification } from "../src/lib/message-notification.ts";
import { lookupCallWhenConnected } from "../src/lib/notification-link.ts";

const workerSource = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const device = { owner: 17, id: "3cdf57e8-e67a-4290-89ca-0c813a9727e3" };

function notificationFixture(t) {
  const listeners = new Map();
  const visible = new Map();
  const shown = [];
  const pending = new Map();
  const locks = {
    request(tag, options, callback = options) {
      const work = (pending.get(tag) ?? Promise.resolve()).then(callback);
      pending.set(tag, work.catch(() => {}));
      return work;
    }
  };
  const registration = {
    active: {},
    async getNotifications({ tag }) { return visible.has(tag) ? [visible.get(tag)] : []; },
    async showNotification(title, options) {
      await setImmediate();
      visible.set(options.tag, options);
      shown.push({ title, ...options });
    }
  };
  const navigations = [];
  const self = {
    addEventListener: (name, handler) => listeners.set(name, handler),
    location: { origin: "https://chatty.fixture.test" },
    navigator: { locks },
    registration,
    clients: { matchAll: async () => [], openWindow: async (href) => navigations.push(href) }
  };
  const context = createContext({ self, URL, device });
  runInContext(workerSource, context);
  runInContext("pushDevice = async () => device", context);
  t.mock.getter(globalThis, "navigator", () => ({ locks, serviceWorker: { getRegistration: async () => registration } }));

  function emit(name, event) {
    let task;
    listeners.get(name)({ ...event, waitUntil: (work) => { task = work; } });
    return task;
  }
  return { shown, visible, navigations,
    socket: (id) => showMessageNotification(device.owner, 4, id, "Socket message", new AbortController().signal),
    push: (id, options) => emit("push", { data: { json: () => ({ kind: "message", chatId: 4, messageId: id,
      expires: Date.now() + 30_000, subscription: device.id, body: "Open Chatty to read your message.", ...options }) } }),
    click: (tag) => emit("notificationclick", { notification: { data: visible.get(tag).data, close() {} } })
  };
}

test("socket and push share one visible notification across either arrival order and a race", async (t) => {
  const fixture = notificationFixture(t);
  await fixture.socket(41);
  await fixture.push(41);
  await fixture.push(42);
  await fixture.socket(42);
  await Promise.all([fixture.socket(43), fixture.push(43), fixture.socket(43)]);
  assert.deepEqual(fixture.shown.map(({ tag }) => tag), ["chatty:17:41", "chatty:17:42", "chatty:17:43"]);
  await fixture.click("chatty:17:41");
  await fixture.click("chatty:17:42");
  assert.deepEqual(fixture.navigations, Array(2).fill("https://chatty.fixture.test/chat?open=4&via=message"));
});

test("an opted-in push preview silently updates the same socket notification", async (t) => {
  const fixture = notificationFixture(t);
  await fixture.socket(41);
  await fixture.push(41, { preview: true, body: "Opted-in preview" });
  await fixture.push(41, { preview: true, body: "Opted-in preview" });
  assert.equal(fixture.visible.size, 1);
  assert.equal(fixture.shown.length, 2);
  const notification = fixture.visible.get("chatty:17:41");
  assert.equal(notification.body, "Opted-in preview");
  assert.equal(notification.silent, true);
  assert.equal(notification.renotify, false);
});

test("push preserves distinct call IDs, accepts legacy messages and ignores mismatched devices", async (t) => {
  const fixture = notificationFixture(t);
  const callId = "7b2ec9bf-dd90-4139-a8df-20b14cac385d";
  await fixture.push(undefined, { kind: "call", callId });
  await fixture.push(undefined, { kind: "call", callId });
  await fixture.push(undefined, { kind: "call", callId: "0210d186-993c-4f12-b61a-d188676d60f3" });
  await fixture.push(undefined);
  await fixture.push(42, { subscription: "3511c1ed-b86b-4c61-ba5c-f51ff2e4ffbf" });
  assert.deepEqual(fixture.shown.map(({ tag }) => tag), [
    `chatty:call:17:${callId}`, "chatty:call:17:0210d186-993c-4f12-b61a-d188676d60f3", "chatty-push:message:4"
  ]);
  await fixture.click(`chatty:call:17:${callId}`);
  assert.deepEqual(fixture.navigations, ["https://chatty.fixture.test/chat?open=4&via=call"]);
});

test("group call lookup waits for connect and ignores the previous connection's result", async () => {
  const socket = Object.assign(new EventEmitter(), { connected: false });
  const requests = [];
  const results = [];
  const stop = lookupCallWhenConnected(socket, () => new Promise((resolve) => requests.push(resolve)), (value) => results.push(value));
  assert.equal(requests.length, 0);
  socket.connected = true;
  socket.emit("connect");
  socket.connected = false;
  socket.emit("disconnect");
  socket.connected = true;
  socket.emit("connect");
  assert.equal(requests.length, 2);
  requests[0]("stale call");
  requests[1]("current call");
  await setImmediate();
  assert.deepEqual(results, ["current call"]);
  stop();
  socket.emit("connect");
  assert.equal(requests.length, 2);
});

test("an already-connected socket resolves a missing call and cancels pending work on cleanup", async () => {
  const socket = Object.assign(new EventEmitter(), { connected: true });
  const results = [];
  const stop = lookupCallWhenConnected(socket, async () => null, (value) => results.push(value));
  await setImmediate();
  stop();
  const cancel = lookupCallWhenConnected(socket, async () => "cancelled call", (value) => results.push(value));
  cancel();
  await setImmediate();
  assert.deepEqual(results, [null]);
});
