import { fixtureHeaders, fixtureJson, fixtureSocket, mediaCookieHeader } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { crc32, deflateSync } from "node:zlib";
import test from "node:test";
import jwt from "jsonwebtoken";
import { io as connect } from "../../frontend/node_modules/socket.io-client/build/esm/index.js";

const databaseUrl = process.env.CHATTY_TEST_DATABASE_URL;
assert.ok(databaseUrl && /^\/chatty_attachment_test_[a-z0-9_]+$/.test(new URL(databaseUrl).pathname),
  "Set CHATTY_TEST_DATABASE_URL to a dedicated chatty_attachment_test_* schema");
const uploadRoot = await mkdtemp(join(tmpdir(), "chatty-attachment-test-"));
const origin = "https://chatty.test";
process.env.DATABASE_URL = databaseUrl;
process.env.CHATTY_UPLOAD_DIR = uploadRoot;
process.env.CLIENT_URL = origin;
process.env.JWT_SECRET = randomBytes(48).toString("hex");

const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { initSocket } = await import("../dist/socket/index.js");
const { cleanupAttachments } = await import("../dist/services/attachment-cleanup.js");

function pngChunk(type, data = Buffer.alloc(0)) {
  const content = Buffer.concat([Buffer.from(type), data]);
  const chunk = Buffer.alloc(content.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  content.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(content), chunk.length - 4);
  return chunk;
}

const image = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  pngChunk("IHDR", Buffer.from("00000001000000010802000000", "hex")),
  pngChunk("IDAT", deflateSync(Buffer.from([0, 20, 200, 60]))),
  pngChunk("IEND")
]);

const audio = Buffer.alloc(844, 128);
Buffer.from("524946464403000057415645666d74201000000001000100401f0000401f0000010008006461746120030000", "hex").copy(audio);
const document = Buffer.from("Chatty attachment test\n");

function mp4Box(name, ...parts) {
  const payload = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(header.length + payload.length);
  header.write(name, 4, "ascii");
  return Buffer.concat([header, payload]);
}

const video = Buffer.concat([
  mp4Box("ftyp", Buffer.from("isom0000isom")),
  mp4Box("moov", mp4Box("trak", mp4Box("mdia", mp4Box("hdlr", Buffer.alloc(8), Buffer.from("vide"))))),
  mp4Box("mdat", Buffer.from([1, 2, 3, 4]))
]);

test("attachments over HTTP and normal Socket.IO messaging", { timeout: 90000 }, async (t) => {
  const server = createServer(app);
  const hub = initSocket(server);
  t.after(async () => {
    await hub.close();
    await hub.drainPresence();
    await prisma.$disconnect();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { method = "GET", token, body, headers } = {}) {
    return fetch(base + path, {
      method,
      signal: AbortSignal.timeout(15000),
      headers: {
        ...fixtureHeaders(token),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  }

  async function register(name) {
    const response = await request("/api/auth/register", {
      method: "POST",
      body: { name, email: `${randomUUID()}@chatty.test`, password: randomUUID() }
    });
    assert.equal(response.status, 201);
    return fixtureJson(response);
  }

  const alice = await register("Attachment sender");
  const bob = await register("Chat recipient");
  const charlie = await register("Outside participant");
  const chatResponse = await request("/api/chats/group", {
    method: "POST", token: alice.token, body: { title: "Attachment regression", memberIds: [bob.user.id] }
  });
  assert.equal(chatResponse.status, 201);
  const { chat } = await chatResponse.json();
  const mediaHeaders = { Origin: origin, "X-Chatty-Media": "1" };

  async function mediaSession(token, headers = mediaHeaders) {
    return request("/api/media/session", { method: "POST", token, headers });
  }

  async function cookieFor(token) {
    const response = await mediaSession(token);
    assert.equal(response.status, 204);
    const cookie = response.headers.get("set-cookie");
    const [, ...attributes] = cookie.split(";");
    const options = attributes.join(";");
    assert.match(options, /HttpOnly/i);
    assert.match(options, /Secure/i);
    assert.match(options, /SameSite=Strict/i);
    assert.match(options, /Path=\/api\/media/i);
    assert.match(options, /Max-Age=\d+/i);
    assert.doesNotMatch(options, /Domain=/i);
    return mediaCookieHeader(response, token);
  }

  async function upload(token, bytes, fileName, mimeType, kind) {
    return request("/api/uploads", {
      method: "POST", token,
      body: { fileName, mimeType, kind, dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}` }
    });
  }

  async function uploadFile(bytes, fileName, mimeType, kind) {
    const response = await upload(alice.token, bytes, fileName, mimeType, kind);
    assert.equal(response.status, 201);
    const { file } = await fixtureJson(response);
    assert.deepEqual(Object.keys(file).sort(), ["fileName", "id", "kind", "mimeType", "size"]);
    return file;
  }

  function send(token, type, content, attachmentId) {
    return request("/api/messages", {
      method: "POST", token, body: { chatId: chat.id, type, content, attachmentId }
    });
  }

  function media(message, cookie, headers = {}, method = "GET") {
    return request(`/api/media/messages/${message.id}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
  }

  const aliceCookie = await cookieFor(alice.token);
  const bobCookie = await cookieFor(bob.token);
  const charlieCookie = await cookieFor(charlie.token);
  const imageFile = await uploadFile(image, "pixel.png", "image/png", "media");

  await t.test("anonymous access, CSRF, content validation and upload size limits", async () => {
    assert.equal((await media({ id: 1 })).status, 401);
    assert.equal((await mediaSession(undefined)).status, 401);
    assert.equal((await mediaSession(alice.token, { Origin: origin })).status, 403);
    assert.equal((await mediaSession(alice.token, { ...mediaHeaders, Origin: "https://another.test" })).status, 403);
    const badLogout = await request("/api/media/session", {
      method: "DELETE", token: alice.token, headers: { Origin: origin, Cookie: aliceCookie }
    });
    assert.equal(badLogout.status, 403);
    assert.equal((await upload(undefined, image, "pixel.png", "image/png", "media")).status, 401);
    assert.equal((await upload(alice.token, document, "pixel.png", "image/png", "media")).status, 415);
    assert.equal((await upload(alice.token, image.subarray(0, 24), "pixel.png", "image/png", "media")).status, 415);
    assert.equal((await upload(alice.token, image, "pixel.png", "image/png", "voice")).status, 415);
    assert.equal((await upload(alice.token, image, "image.svg", "image/svg+xml", "media")).status, 415);
    const oversized = Buffer.alloc(50 * 1024 * 1024 + 1);
    assert.equal((await upload(alice.token, oversized, "large.txt", "text/plain", "document")).status, 413);
  });

  await t.test("cross-account, expired, wrong type and duplicate links", async () => {
    assert.equal((await send(bob.token, "IMAGE", "Recipient upload", imageFile.id)).status, 409);
    assert.equal((await send(alice.token, "AUDIO", "Wrong type", imageFile.id)).status, 409);
    const expired = await uploadFile(document, "expired.txt", "text/plain", "document");
    await prisma.attachment.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } });
    assert.equal((await send(alice.token, "FILE", "Expired", expired.id)).status, 409);
    const first = await send(alice.token, "IMAGE", "pixel.png", imageFile.id);
    assert.equal(first.status, 201);
    const { message } = await first.json();
    assert.deepEqual(message.attachment, { fileName: "pixel.png", mimeType: "image/png", size: image.length });
    assert.match(message.attachmentUrl, /^\/api\/media\/messages\/\d+$/);
    assert.equal((await send(alice.token, "IMAGE", "Duplicate", imageFile.id)).status, 409);
    assert.equal((await prisma.message.count({ where: { chatId: chat.id } })), 1);
    const attachment = await prisma.attachment.findUniqueOrThrow({ where: { id: imageFile.id } });
    assert.equal((await request(`/uploads/${attachment.storedPath}`)).status, 404);
    assert.equal((await media(message)).status, 401);
    assert.equal((await media(message, charlieCookie)).status, 404);
    const downloaded = await media(message, bobCookie);
    assert.equal(downloaded.status, 200);
    assert.match(downloaded.headers.get("cache-control"), /no-store/);
    assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), image);

    const removed = await request(`/api/chats/${chat.id}/members/${bob.user.id}`, { method: "DELETE", token: alice.token });
    assert.equal(removed.status, 200);
    assert.equal((await media(message, bobCookie, { Range: "bytes=0-5" })).status, 404);
    const added = await request(`/api/chats/${chat.id}/members`, {
      method: "POST", token: alice.token, body: { userId: bob.user.id }
    });
    assert.equal(added.status, 201);
    const deleted = await request(`/api/messages/${message.id}/everyone`, { method: "DELETE", token: alice.token });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).message.attachment, null);
    assert.equal((await media(message, aliceCookie)).status, 404);
    assert.equal((await media(message, bobCookie)).status, 404);
  });

  await t.test("audio and video ranges, document downloads, and real-time messaging", async (subtest) => {
    const sockets = [bob, alice].map(({ token }) => connect(base, { ...fixtureSocket(token), reconnection: false }));
    subtest.after(async () => {
      sockets.forEach((socket) => socket.disconnect());
      await delay(200);
    });
    await Promise.all(sockets.map((socket) => once(socket, "connect")));
    await delay(200);
    const [receiving, sending] = sockets;
    const live = once(receiving, "chat_updated");
    const text = await sending.timeout(5000).emitWithAck("send_message", { chatId: chat.id, content: "Regular chat message" });
    assert.equal(text.ok, true);
    assert.equal((await live)[0].message.id, text.message.id);
    const note = await uploadFile(audio, "note.wav", "audio/wav", "voice");
    const voice = await sending.timeout(5000).emitWithAck("send_message", {
      chatId: chat.id, content: "Voice message", type: "AUDIO", attachmentId: note.id
    });
    assert.equal(voice.ok, true);
    const range = await media(voice.message, bobCookie, { Range: "bytes=4-7" });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get("content-range"), `bytes 4-7/${audio.length}`);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), audio.subarray(4, 8));
    assert.equal((await media(voice.message, bobCookie, { Range: "bytes=900-1000" })).status, 416);
    const head = await media(voice.message, bobCookie, {}, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get("content-length")), audio.length);

    const clip = await uploadFile(video, "clip.mp4", "video/mp4", "media");
    const sentVideo = await send(alice.token, "FILE", "Video clip", clip.id);
    assert.equal(sentVideo.status, 201);
    const videoRange = await media((await sentVideo.json()).message, bobCookie, { Range: "bytes=0-15" });
    assert.equal(videoRange.status, 206);
    assert.equal(videoRange.headers.get("content-type"), "video/mp4");
    assert.deepEqual(Buffer.from(await videoRange.arrayBuffer()), video.subarray(0, 16));

    const file = await uploadFile(document, "sample.txt", "text/plain", "document");
    const posted = await send(alice.token, "FILE", "Sample document", file.id);
    assert.equal(posted.status, 201);
    const downloaded = await media((await posted.json()).message, bobCookie);
    assert.match(downloaded.headers.get("content-disposition"), /attachment;.*sample\.txt/);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), document);
    const history = await request(`/api/messages/${chat.id}`, { token: bob.token });
    assert.ok((await history.json()).messages.some((message) => message.id === text.message.id));

    const edited = await sending.timeout(5000).emitWithAck("edit_message", {
      messageId: text.message.id, content: "Edited chat message"
    });
    assert.equal(edited.ok, true);
    assert.equal(edited.message.content, "Edited chat message");
    const reaction = await request(`/api/messages/${text.message.id}/reactions`, {
      method: "POST", token: bob.token, body: { emoji: "👍" }
    });
    assert.equal(reaction.status, 201);
    const pin = await request(`/api/chats/${chat.id}/pin`, {
      method: "PATCH", token: bob.token, body: { isPinned: true }
    });
    assert.equal(pin.status, 200);
    assert.equal((await pin.json()).member.isPinned, true);
    const archive = await request(`/api/chats/${chat.id}/archive`, {
      method: "PATCH", token: bob.token, body: { isArchived: true }
    });
    assert.equal(archive.status, 200);
    assert.equal((await archive.json()).member.isArchived, true);
    const seen = await request(`/api/messages/${chat.id}/seen`, { method: "POST", token: bob.token });
    assert.equal(seen.status, 200);
    const removed = await sending.timeout(5000).emitWithAck("delete_message_everyone", { messageId: text.message.id });
    assert.equal(removed.ok, true);
    assert.equal(removed.message.deletedForEveryone, true);
  });

  await t.test("legacy provenance, dry-run, and repeatable cleanup", async () => {
    const directory = "2025-01-01";
    const storedPath = `${directory}/1234567890123-${randomUUID()}.png`;
    await mkdir(join(uploadRoot, directory), { recursive: true });
    await writeFile(join(uploadRoot, storedPath), image);
    const legacy = await prisma.message.create({
      data: { chatId: chat.id, senderId: alice.user.id, type: "IMAGE", content: "Legacy image", attachmentUrl: `/uploads/${storedPath}` }
    });
    assert.equal((await media(legacy, bobCookie)).status, 404);
    const matched = await prisma.attachment.create({
      data: {
        uploaderId: alice.user.id, storedPath, fileName: "legacy.png", mimeType: "image/png",
        kind: "media", size: image.length, expiresAt: new Date(0)
      }
    });
    assert.equal((await media(legacy, bobCookie)).status, 200);
    await prisma.message.create({
      data: { chatId: chat.id, senderId: bob.user.id, type: "IMAGE", content: "Ambiguous legacy", attachmentUrl: `/uploads/${storedPath}` }
    });
    assert.equal((await media(legacy, bobCookie)).status, 404);

    const dryRun = await cleanupAttachments();
    assert.ok(dryRun.eligible >= 2);
    assert.equal(dryRun.removed, 0);
    assert.ok(dryRun.preserved >= 1);
    const cleanup = await cleanupAttachments({ dryRun: false });
    assert.equal(cleanup.removed, dryRun.eligible);
    assert.equal(cleanup.retryable, 0);
    assert.ok(await prisma.attachment.findUnique({ where: { id: matched.id } }));
    await access(join(uploadRoot, storedPath));
    assert.equal((await cleanupAttachments({ dryRun: false })).removed, 0);
  });

  await t.test("logout revokes cookie replay and expired JWT bounds media lifetime", async () => {
    const logout = await request("/api/media/session", { method: "DELETE", token: alice.token, headers: { ...mediaHeaders, Cookie: aliceCookie } });
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get("set-cookie"), /Expires=Thu, 01 Jan 1970/);
    assert.equal((await media({ id: 1 }, aliceCookie)).status, 401);
    assert.equal((await mediaSession(alice.token)).status, 401);

    const short = jwt.sign({ userId: charlie.user.id, version: 0 }, process.env.JWT_SECRET,
      { expiresIn: 3, issuer: "chatty", audience: "chatty-browser-session", jwtid: randomUUID() });
    const shortCookie = await cookieFor(short);
    await delay(3100);
    assert.equal((await media({ id: 1 }, shortCookie)).status, 401);
  });
});
