import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import dotenv from "dotenv";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/);
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const root = await mkdtemp(path.join(tmpdir(), "chatty-health-"));
Object.assign(process.env, dotenv.parse(readFileSync(new URL("../.env.example", import.meta.url))), {
  NODE_ENV: "test", DATABASE_URL: database.href, JWT_SECRET: randomBytes(48).toString("hex"),
  CHATTY_UPLOAD_DIR: root, CHATTY_UPLOAD_MIN_FREE_BYTES: "0"
});
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { config } = await import("../dist/config.js");
const { logEvent } = await import("../dist/utils/logger.js");
const { noteWorker } = await import("../dist/services/operations-metrics.js");
test.after(async () => { await prisma.$disconnect(); await rm(root, { recursive: true, force: true }); });

test("structured logs allow only bounded operational fields", (t) => {
  const sink = t.mock.method(console, "log", () => {});
  logEvent("info", "startup", { port: 5000, environment: "test", password: "private-fixture", token: "private-fixture",
    url: "private-fixture", message: "private-fixture", headers: { authorization: "private-fixture" } });
  const line = sink.mock.calls[0].arguments[0];
  assert.equal(line.includes("private-fixture"), false);
  assert.equal(JSON.parse(line).event, "startup");
  assert.equal(JSON.parse(line).port, 5000);
});

test("local diagnostics report DB, storage, jobs and workers; forwarded requests are denied", async (t) => {
  noteWorker("push", true);
  noteWorker("maintenance", true);
  const server = createServer(app);
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const route of ["/health", "/ready", "/metrics"]) {
    assert.equal((await fetch(base + route, { headers: { "X-Forwarded-For": "192.0.2.1" } })).status, 404);
  }
  assert.equal((await fetch(base + "/health")).status, 200);
  const ready = await fetch(base + "/ready");
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get("cache-control"), "no-store");
  const report = await ready.json();
  assert.equal(report.database, "ok");
  assert.equal(report.storage.status, "ok");
  assert.equal(report.jobs.status, "ok");
  assert.equal(report.workers.push.status, "ok");
  const metrics = await (await fetch(base + "/metrics")).json();
  assert.ok(metrics.http.total >= 5);
  assert.ok(metrics.memoryBytes > 0);
  const floor = config.uploadLimits.minFreeBytes;
  config.uploadLimits.minFreeBytes = Number.MAX_SAFE_INTEGER;
  try {
    await delay(2100);
    const low = await fetch(base + "/ready");
    assert.equal(low.status, 503);
    assert.equal((await low.json()).storage.status, "low_space");
  } finally { config.uploadLimits.minFreeBytes = floor; }
});
