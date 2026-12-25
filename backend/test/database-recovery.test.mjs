import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

test("encrypted backup, integrity, media consistency and isolated restore", { timeout: 120000 }, async (t) => {
  const source = new URL(process.env.CHATTY_TEST_DATABASE_URL);
  const target = new URL(process.env.CHATTY_TEST_RESTORE_URL);
  assert.match(source.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/);
  assert.match(target.pathname, /^\/chatty_restore_test_[a-z0-9_]+$/);
  assert.ok(source.hostname === "127.0.0.1" && target.hostname === "127.0.0.1" && source.port !== target.port);
  const db = new PrismaClient({ datasourceUrl: source.href });
  const restored = new PrismaClient({ datasourceUrl: target.href });
  const root = await mkdtemp(path.join(tmpdir(), "chatty-recovery-fixture-"));
  t.after(async () => { await db.$disconnect(); await restored.$disconnect(); await rm(root, { recursive: true, force: true }); });
  const media = path.join(root, "media"), backups = path.join(root, "backups"), recovered = path.join(root, "restored");
  for (const dir of [media, backups, recovered]) await mkdir(dir, { mode: 0o700 });
  const id = randomUUID();
  const storedPath = `validated/2026-12-22/1760000000000-${id}.txt`;
  const bytes = Buffer.from("private recovery fixture");
  await mkdir(path.dirname(path.join(media, storedPath)), { recursive: true });
  await writeFile(path.join(media, storedPath), bytes, { mode: 0o600 });
  const user = await db.user.create({ data: { name: "Recovery fixture", email: id + "@fixture.test", password: "fixture" } });
  await db.attachment.create({ data: { uploaderId: user.id, storedPath, fileName: "fixture.txt", kind: "document", mimeType: "text/plain", size: bytes.length } });
  const options = process.env.CHATTY_TEST_MYSQL_OPTIONS ?? path.join(root, "mysql.cnf");
  if (!process.env.CHATTY_TEST_MYSQL_OPTIONS) await writeFile(options, "[client]\nuser=root\n", { mode: 0o600 });
  const settings = {
    ...process.env, CHATTY_BACKUP_DIR: backups, CHATTY_BACKUP_MEDIA_DIR: media,
    CHATTY_BACKUP_KEY: randomBytes(32).toString("base64url"), CHATTY_BACKUP_MYSQL_OPTIONS: options,
    CHATTY_BACKUP_DATABASE: source.pathname.slice(1), CHATTY_BACKUP_PORT: source.port, CHATTY_BACKUP_QUIESCED: "yes",
    CHATTY_RESTORE_DATABASE: target.pathname.slice(1), CHATTY_RESTORE_PORT: target.port,
    CHATTY_RESTORE_MYSQL_OPTIONS: options, CHATTY_RESTORE_MEDIA_DIR: recovered
  };
  const cli = new URL("../scripts/recovery.mjs", import.meta.url);
  const run = (args, overrides = {}) => spawnSync(process.execPath, [fileURLToPath(cli), ...args],
    { env: { ...settings, ...overrides }, encoding: "utf8", windowsHide: true, timeout: 60000 });
  const result = run(["backup"]);
  assert.equal(result.status, 0, result.stderr);
  const { backup } = JSON.parse(result.stdout);
  assert.equal(run(["verify", backup]).status, 0);
  assert.equal(run(["restore", backup], { CHATTY_RESTORE_PORT: source.port, CHATTY_RESTORE_DATABASE: source.pathname.slice(1) }).status, 1);
  assert.equal(run(["restore", backup]).status, 0);
  assert.equal((await restored.user.findUniqueOrThrow({ where: { id: user.id } })).email, user.email);
  assert.ok((await readFile(path.join(recovered, storedPath))).equals(bytes));
  assert.equal(run(["restore", backup]).status, 1);
  assert.equal(run(["retention"]).status, 0);
  const artifact = (await readdir(path.join(backups, backup))).find((name) => name.startsWith("media-"));
  const file = path.join(backups, backup, artifact);
  const encrypted = await readFile(file);
  assert.equal(encrypted.includes(bytes), false);
  encrypted[encrypted.length - 1] ^= 1;
  await writeFile(file, encrypted);
  assert.equal(run(["verify", backup]).status, 1);
});
