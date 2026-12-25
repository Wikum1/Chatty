import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { appendFile, lstat, mkdir, open, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { Readable, Transform, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import path from "node:path";

const exec = promisify(execFile);
const env = process.env;
const key = Buffer.from(env.CHATTY_BACKUP_KEY ?? "", "base64url");
const backupName = /^chatty-\d{13}-[a-f0-9-]{36}$/;
const schemaName = /^[a-zA-Z0-9_]{1,64}$/;
const fail = (message) => { throw new Error(message); };

function relativePath(value) {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes(":") ||
    value.split("/").some((part) => !part || part === "." || part === ".." || /[<>:"|?*\x00-\x1f]/.test(part))) {
    fail("Invalid media path");
  }
  return value;
}

async function directory(value) {
  if (!value || !path.isAbsolute(value)) fail("An absolute private directory is required");
  const canonical = await realpath(value);
  const info = await lstat(canonical);
  if (!info.isDirectory() || (process.platform !== "win32" && (info.mode & 0o077))) fail("Directory must be private");
  return canonical;
}

function overlaps(a, b) {
  const inside = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === "" || (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep));
  };
  return inside(a, b) || inside(b, a);
}

async function database(prefix) {
  const schema = env[prefix + "_DATABASE"];
  const port = Number(env[prefix + "_PORT"]);
  const options = env[prefix + "_MYSQL_OPTIONS"];
  if (!schemaName.test(schema ?? "") || !Number.isInteger(port) || port < 1 || port > 65535 ||
    !options || !path.isAbsolute(options)) fail("Explicit database, port and private MySQL options file are required");
  const info = await lstat(options);
  if (!info.isFile() || (process.platform !== "win32" && (info.mode & 0o077))) fail("MySQL options file must be private");
  // Only client connection options are accepted. Dump and restore scope are fixed by this tool.
  const lines = (await readFile(options, "utf8")).split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#") && !line.startsWith(";"));
  if (lines[0] !== "[client]" || !lines.slice(1).every((line) => /^(user|password|ssl-mode|ssl-ca|ssl-cert|ssl-key)\s*=/.test(line))) fail("Use a client-only MySQL options file");
  const args = [`--defaults-file=${options}`, "--protocol=TCP", "--host=127.0.0.1", `--port=${port}`];
  const mysql = env.CHATTY_MYSQL_BIN || "mysql";
  const dump = env.CHATTY_MYSQLDUMP_BIN || "mysqldump";
  const query = async (sql) => {
    try {
      const result = await exec(mysql, [...args, "--batch", "--raw", "--skip-column-names", `--database=${schema}`, "-e", sql],
        { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
      return result.stdout.trim();
    } catch { fail("MySQL query failed"); }
  };
  const server = await query("SELECT @@server_uuid");
  if (!/^[a-f0-9-]{36}$/i.test(server)) fail("MySQL server identity unavailable");
  return { schema, args, mysql, dump, query, server };
}

async function references(db) {
  const attachments = await db.query("SELECT HEX(storedPath), size FROM Attachment ORDER BY storedPath");
  const values = attachments ? attachments.split("\n").map((line) => {
    const [hex, size] = line.split("\t");
    return { path: relativePath(Buffer.from(hex, "hex").toString("utf8")), size: Number(size) };
  }) : [];
  const legacy = await db.query("SELECT HEX(attachmentUrl) FROM Message WHERE attachmentUrl IS NOT NULL ORDER BY attachmentUrl");
  const known = new Set(values.map((entry) => entry.path));
  for (const hex of legacy ? legacy.split("\n") : []) {
    const url = Buffer.from(hex, "hex").toString("utf8");
    let pathname;
    try { pathname = new URL(url, "https://fixture.invalid").pathname; } catch { continue; }
    const match = /^\/uploads\/(\d{4}-\d{2}-\d{2}\/\d{13}-[a-f0-9-]{36}\.[a-z0-9]{1,12})$/.exec(pathname);
    if (match && !known.has(match[1])) { known.add(match[1]); values.push({ path: match[1], size: null }); }
  }
  return values.sort((a, b) => a.path.localeCompare(b.path));
}

async function* files(root, prefix = "") {
  for (const name of (await readdir(path.join(root, prefix))).sort()) {
    const rel = relativePath(prefix ? prefix + "/" + name : name);
    const full = path.join(root, rel);
    const info = await lstat(full);
    if (info.isSymbolicLink() || path.relative(await realpath(full), full) !== "") fail("Media contains a linked path");
    if (info.isDirectory()) yield* files(root, rel);
    else if (info.isFile()) yield { path: rel, size: info.size };
    else fail("Media contains an unsupported file");
  }
}

function digestStream() {
  const hash = createHash("sha256");
  let size = 0;
  const stream = new Transform({ transform(chunk, _encoding, cb) { hash.update(chunk); size += chunk.length; cb(null, chunk); } });
  return { stream, result: () => ({ size, sha256: hash.digest("hex") }) };
}

async function encrypt(source, output) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const digest = digestStream();
  await writeFile(output, nonce, { flag: "wx", mode: 0o600 });
  await pipeline(source, digest.stream, cipher, createWriteStream(output, { flags: "a" }));
  await appendFile(output, cipher.getAuthTag());
  return digest.result();
}

async function decrypt(input, destination, expected) {
  const info = await lstat(input);
  if (!info.isFile() || info.size < 28) fail("Invalid encrypted artifact");
  const nonce = Buffer.alloc(12), tag = Buffer.alloc(16);
  const handle = await open(input, "r");
  try { await handle.read(nonce, 0, 12, 0); await handle.read(tag, 0, 16, info.size - 16); }
  finally { await handle.close(); }
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  const digest = digestStream();
  const source = info.size === 28 ? Readable.from([]) : createReadStream(input, { start: 12, end: info.size - 17 });
  await pipeline(source, decipher, digest.stream, destination);
  const actual = digest.result();
  if (expected && (actual.size !== expected.size || actual.sha256 !== expected.sha256)) fail("Artifact integrity check failed");
  return actual;
}

function consistent(refs, media) {
  const sizes = new Map(media.map((item) => [item.path, item.size]));
  if (sizes.size !== media.length || refs.some((ref) => !sizes.has(ref.path) || (ref.size !== null && sizes.get(ref.path) !== ref.size))) {
    fail("Database/media consistency check failed");
  }
}

async function childStream(program, args, action, input = false) {
  const child = spawn(program, args, { stdio: [input ? "pipe" : "ignore", input ? "ignore" : "pipe", "ignore"], windowsHide: true });
  const finished = once(child, "close");
  try {
    const result = await action(input ? child.stdin : child.stdout);
    const [code] = await finished;
    if (code !== 0) fail("MySQL backup or restore command failed");
    return result;
  } catch { child.kill(); await finished.catch(() => {}); fail("MySQL backup or restore command failed"); }
}

async function backup(base) {
  if (env.CHATTY_BACKUP_QUIESCED !== "yes") fail("Stop all writers and confirm CHATTY_BACKUP_QUIESCED=yes");
  const db = await database("CHATTY_BACKUP");
  const mediaRoot = await directory(env.CHATTY_BACKUP_MEDIA_DIR);
  if (overlaps(base, mediaRoot)) fail("Backup and media directories must be separate");
  const refs = await references(db);
  const name = `chatty-${Date.now()}-${randomUUID()}`;
  const stage = path.join(base, "." + name + ".pending");
  await mkdir(stage, { mode: 0o700 });
  const databaseArtifact = await childStream(db.dump, [...db.args, "--single-transaction", "--no-tablespaces", "--set-gtid-purged=OFF",
    "--skip-add-drop-table", "--skip-add-locks", "--skip-triggers", "--skip-routines", "--skip-events", "--hex-blob", db.schema],
    (source) => encrypt(source, path.join(stage, "database.enc")));
  const media = [];
  for await (const file of files(mediaRoot)) {
    const artifact = `media-${media.length}.enc`;
    const data = await encrypt(createReadStream(path.join(mediaRoot, file.path)), path.join(stage, artifact));
    if (data.size !== file.size) fail("Media changed during backup");
    media.push({ path: file.path, artifact, ...data });
  }
  consistent(refs, media);
  if (JSON.stringify(refs) !== JSON.stringify(await references(db))) fail("Database references changed during backup");
  const manifest = { version: 1, name, createdAt: Date.now(), source: { server: db.server, schema: db.schema }, database: databaseArtifact, references: refs, media };
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const sealed = Buffer.concat([nonce, cipher.update(JSON.stringify(manifest)), cipher.final(), cipher.getAuthTag()]);
  await writeFile(path.join(stage, "manifest.enc"), sealed, { flag: "wx", mode: 0o600 });
  await verify(stage, name);
  await rename(stage, path.join(base, name));
  console.log(JSON.stringify({ backup: name, verified: true, mediaFiles: media.length }));
}

async function manifestAt(folder, name) {
  const input = path.join(folder, "manifest.enc");
  const info = await lstat(input);
  if (!info.isFile() || info.size < 28 || info.size > 64 * 1024 * 1024) fail("Invalid backup manifest");
  const sealed = await readFile(input);
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(-16));
  const data = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()]).toString("utf8"));
  if (data.version !== 1 || data.name !== name || !Array.isArray(data.media) || !Array.isArray(data.references)) fail("Invalid backup manifest");
  const unique = new Set();
  for (const [i, file] of data.media.entries()) {
    relativePath(file.path);
    if (file.artifact !== `media-${i}.enc` || unique.has(file.path.toLowerCase())) fail("Invalid backup artifact mapping");
    unique.add(file.path.toLowerCase());
  }
  consistent(data.references, data.media);
  return data;
}

async function verify(folder, name) {
  const data = await manifestAt(folder, name);
  const discard = () => new Writable({ write(_chunk, _encoding, done) { done(); } });
  await decrypt(path.join(folder, "database.enc"), discard(), data.database);
  for (const file of data.media) await decrypt(path.join(folder, file.artifact), discard(), file);
  return data;
}

async function restore(folder, name) {
  const data = await verify(folder, name);
  const db = await database("CHATTY_RESTORE");
  if (!/^chatty_restore_test_[a-z0-9_]+$/.test(db.schema) || db.server === data.source.server ||
    Number(await db.query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()")) !== 0) {
    fail("Restore requires an empty disposable schema on a different MySQL instance");
  }
  const target = await directory(env.CHATTY_RESTORE_MEDIA_DIR);
  if ((await readdir(target)).length || overlaps(folder, target)) fail("Restore media directory must be empty and separate");
  await childStream(db.mysql, [...db.args, `--database=${db.schema}`],
    (stdin) => decrypt(path.join(folder, "database.enc"), stdin, data.database), true);
  for (const file of data.media) {
    const dest = path.join(target, file.path);
    await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    await decrypt(path.join(folder, file.artifact), createWriteStream(dest, { flags: "wx", mode: 0o600 }), file);
  }
  const refs = await references(db);
  if (JSON.stringify(refs) !== JSON.stringify(data.references)) fail("Restored references differ");
  consistent(refs, data.media);
  console.log(JSON.stringify({ restored: true, mediaFiles: data.media.length }));
}

async function main() {
  if (key.length !== 32 || key.toString("base64url") !== env.CHATTY_BACKUP_KEY) fail("A canonical 32-byte CHATTY_BACKUP_KEY is required");
  const base = await directory(env.CHATTY_BACKUP_DIR);
  if (overlaps(base, await realpath(fileURLToPath(new URL("../..", import.meta.url))))) fail("Keep backups outside the project");
  const [command, name] = process.argv.slice(2);
  if (command === "backup" && !name) return backup(base);
  if (command === "retention" && !name) {
    const days = Number(env.CHATTY_BACKUP_RETENTION_DAYS ?? 30);
    if (!Number.isInteger(days) || days < 1 || days > 3650) fail("Invalid retention days");
    const expired = [];
    for (const entry of await readdir(base)) {
      if (!backupName.test(entry)) continue;
      const data = await manifestAt(path.join(base, entry), entry);
      if (data.createdAt < Date.now() - days * 86400000) expired.push(entry);
    }
    console.log(JSON.stringify({ retentionCandidates: expired }));
    return;
  }
  if (!backupName.test(name ?? "")) fail("Explicit backup identifier required");
  const folder = await directory(path.join(base, name));
  if (path.relative(base, path.dirname(folder)) !== "") fail("Invalid backup directory");
  if (command === "verify") { await verify(folder, name); console.log(JSON.stringify({ verified: true })); }
  else if (command === "restore") await restore(folder, name);
  else fail("Use backup, verify, restore or retention");
}

main().catch(() => {
  // Client errors may embed credential paths or SQL/data. Emit only a fixed failure message.
  console.error("Chatty recovery operation failed. Review the documented configuration and fixture state.");
  process.exitCode = 1;
});
