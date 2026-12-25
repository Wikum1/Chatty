import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import dotenv from "dotenv";
import { fixtureHeaders } from "./browser-session-fixture.mjs";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(database.hostname));
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const root = await mkdtemp(path.join(tmpdir(), "chatty-media-storage-"));
const outside = await mkdtemp(path.join(tmpdir(), "chatty-media-outside-"));
Object.assign(process.env, dotenv.parse(readFileSync(new URL("../.env.example", import.meta.url))), {
  NODE_ENV: "test", DATABASE_URL: database.href, JWT_SECRET: randomBytes(48).toString("hex"),
  CHATTY_UPLOAD_DIR: root, CHATTY_UPLOAD_CONCURRENCY: "1", CHATTY_UPLOAD_MIN_FREE_BYTES: "0"
});
const { config } = await import("../dist/config.js");
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { signToken } = await import("../dist/utils/jwt.js");
const { acquireUploadSlot, allocateStoredPath, resolveStoredFile, storeValidatedFile } = await import("../dist/services/attachment-storage.js");
const { recoverAttachmentFiles } = await import("../dist/services/attachment-recovery.js");
const { cleanupAttachments } = await import("../dist/services/attachment-cleanup.js");
test.after(async () => {
  await prisma.$disconnect();
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const content = Buffer.from("fixture media");
const old = new Date(Date.now() - 48 * 3600000);
const dateFolder = old.toISOString().slice(0, 10);
const oldPath = () => `validated/${dateFolder}/${old.getTime()}-${randomUUID()}.txt`;
const filename = (storedPath) => path.join(root, storedPath);
const partPath = (storedPath) => path.join(path.dirname(storedPath), "." + path.basename(storedPath) + ".part");
async function staleFile(storedPath, bytes = content) {
  await mkdir(path.dirname(filename(storedPath)), { recursive: true });
  await writeFile(filename(storedPath), bytes, { flag: "wx" });
  await utimes(filename(storedPath), old, old);
}
const exists = (storedPath) => access(filename(storedPath)).then(() => true, () => false);

test("atomic publishing exposes complete bytes and cleans up link failures without overwriting", async () => {
  const storedPath = allocateStoredPath(".txt");
  const bytes = Buffer.alloc(8 * 1024 * 1024, 65);
  let finished = false;
  const publishing = storeValidatedFile(bytes, ".txt", storedPath).finally(() => { finished = true; });
  while (!finished) {
    try {
      const visible = await readFile(filename(storedPath));
      assert.ok(visible.equals(bytes), "A published file must contain all bytes");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await delay(1);
  }
  await publishing;
  assert.ok((await readFile(filename(storedPath))).equals(bytes));
  assert.equal(await exists(partPath(storedPath)), false);
  assert.equal((await resolveStoredFile(storedPath)).size, bytes.length);
  await assert.rejects(storeValidatedFile(content, ".txt", storedPath), { code: "EEXIST" });
  assert.ok((await readFile(filename(storedPath))).equals(bytes));
  assert.equal(await exists(partPath(storedPath)), false);

  const reserved = allocateStoredPath(".txt");
  await writeFile(filename(partPath(reserved)), content, { flag: "wx" });
  await assert.rejects(storeValidatedFile(bytes, ".txt", reserved), { code: "EEXIST" });
  assert.ok((await readFile(filename(partPath(reserved)))).equals(content));
  assert.equal(await exists(reserved), false);
  await assert.rejects(storeValidatedFile(content, "../txt"), /Invalid attachment extension/);
  await assert.rejects(storeValidatedFile(Buffer.alloc(0), ".txt"), /Invalid attachment size/);
});

test("symlink or Windows junction folders cannot publish or recover outside the root", async () => {
  const folder = "validated/2020-01-01";
  const name = `1577836800000-${randomUUID()}.txt`;
  await writeFile(path.join(outside, name), content);
  await utimes(path.join(outside, name), old, old);
  await symlink(outside, filename(folder), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(storeValidatedFile(content, ".txt", `${folder}/1577836800000-${randomUUID()}.txt`), /Invalid attachment storage directory/);
  await recoverAttachmentFiles({ dryRun: false });
  assert.deepEqual(await readdir(outside), [name]);
});

async function userFixture() {
  return prisma.user.create({ data: { name: "Storage fixture", email: randomUUID() + "@fixture.test", password: "fixture" } });
}

test("admission rejects low disk or busy requests before parsing; aborted bodies release the slot", async (t) => {
  const user = await userFixture();
  const token = signToken({ userId: user.id, version: user.sessionVersion });
  const server = createServer(app);
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const url = `http://127.0.0.1:${server.address().port}/api/uploads`;
  const headers = { ...fixtureHeaders(token), "Content-Type": "application/json" };
  const post = (body) => fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(5000) });

  const floor = config.uploadLimits.minFreeBytes;
  config.uploadLimits.minFreeBytes = Number.MAX_SAFE_INTEGER;
  try {
    const response = await post("{");
    assert.equal(response.status, 507);
    assert.equal((await response.json()).code, "STORAGE_CAPACITY");
  } finally {
    config.uploadLimits.minFreeBytes = floor;
  }
  const held = await acquireUploadSlot();
  try {
    const response = await post("{");
    assert.equal(response.status, 429);
    assert.equal((await response.json()).code, "UPLOAD_BUSY");
  } finally { held(); }
  assert.equal((await post("{")).status, 400);

  const slow = request(url, { method: "POST", headers: { ...headers, "Content-Length": 32 } });
  slow.on("error", () => {});
  slow.write("{");
  t.after(() => slow.destroy());
  // Let authentication and admission complete without a competing slot probe.
  await delay(250);
  await assert.rejects(acquireUploadSlot(), { code: "UPLOAD_BUSY" });
  slow.destroy();
  let recovered = false;
  for (let i = 0; i < 100; i++) {
    try {
      const release = await acquireUploadSlot();
      release();
      recovered = true;
      break;
    } catch (error) {
      assert.equal(error.code, "UPLOAD_BUSY");
    }
    await delay(10);
  }
  assert.equal(recovered, true);
  const response = await post(JSON.stringify({
    dataUrl: "data:text/plain;base64," + content.toString("base64"),
    fileName: "fixture.txt", mimeType: "text/plain", kind: "document"
  }));
  assert.equal(response.status, 201);
  const { file } = await response.json();
  const record = await prisma.attachment.findUniqueOrThrow({ where: { id: file.id } });
  assert.ok((await readFile(filename(record.storedPath))).equals(content));
});

function attachmentData(userId, storedPath) {
  return { uploaderId: userId, storedPath, fileName: "fixture.txt", mimeType: "text/plain", size: content.length, kind: "document" };
}

test("recovery waits for an in-flight registration and preserves its published file", async (t) => {
  const user = await userFixture();
  const storedPath = oldPath();
  await staleFile(storedPath);
  const gate = Promise.withResolvers();
  const reserved = Promise.withResolvers();
  const writing = prisma.$transaction(async (tx) => {
    await tx.attachment.create({ data: attachmentData(user.id, storedPath) });
    reserved.resolve();
    await gate.promise;
  }, { timeout: 15_000 });
  t.after(async () => { gate.resolve(); await writing; });
  await reserved.promise;
  let done = false;
  const recovery = recoverAttachmentFiles({ dryRun: false }).finally(() => { done = true; });
  await delay(150);
  assert.equal(done, false, "The recovery locking read must wait for the upload transaction");
  assert.equal(await exists(storedPath), true);
  gate.resolve();
  await writing;
  const outcome = await recovery;
  assert.equal(outcome.retryable, 0);
  assert.equal(await exists(storedPath), true);
});

test("stale orphan recovery is repeatable and keeps current, referenced and legacy media", async () => {
  const user = await userFixture();
  const orphan = oldPath();
  const stalePart = partPath(oldPath());
  const oldPart = `validated/${dateFolder}/.${randomUUID()}.part`;
  const referenced = oldPath();
  const missingFinal = oldPath();
  const legacy = `${dateFolder}/${old.getTime()}-${randomUUID()}.txt`;
  const legacyReference = oldPath();
  const fresh = allocateStoredPath(".txt");
  for (const item of [orphan, stalePart, oldPart, referenced, partPath(missingFinal), legacy, legacyReference]) await staleFile(item);
  await storeValidatedFile(content, ".txt", fresh);
  await prisma.attachment.create({ data: attachmentData(user.id, referenced) });
  await prisma.attachment.create({ data: attachmentData(user.id, missingFinal) });
  await link(filename(referenced), filename(partPath(referenced)));
  const chat = await prisma.chat.create({ data: { type: "GROUP", createdById: user.id } });
  await prisma.message.create({ data: { chatId: chat.id, senderId: user.id, type: "TEXT", content: "legacy fixture",
    attachmentUrl: "/uploads/" + legacyReference } });

  const dry = await cleanupAttachments();
  assert.equal(dry.recovery.orphanEligible, 1);
  assert.equal(dry.recovery.temporaryEligible, 3);
  assert.equal(dry.recovery.orphanRemoved, 0);
  assert.equal(await exists(orphan), true);
  const actual = await cleanupAttachments({ dryRun: false });
  assert.equal(actual.retryable, 0);
  assert.equal(actual.recovery.orphanRemoved, 1);
  assert.equal(actual.recovery.temporaryRemoved, 3);
  for (const item of [orphan, stalePart, oldPart, partPath(referenced)]) assert.equal(await exists(item), false);
  for (const item of [referenced, partPath(missingFinal), legacy, legacyReference, fresh]) assert.equal(await exists(item), true);
  const repeated = await cleanupAttachments({ dryRun: false });
  assert.equal(repeated.recovery.orphanRemoved + repeated.recovery.temporaryRemoved, 0);
});
