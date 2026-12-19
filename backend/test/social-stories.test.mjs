import { fixtureHeaders, fixtureJson, mediaCookieHeader } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import test from "node:test";

const db = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(db.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/);
const root = await mkdtemp(join(tmpdir(), "chatty-stories-test-"));
process.env.DATABASE_URL = db.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CHATTY_UPLOAD_DIR = root;
process.env.CLIENT_URL = "https://chatty.fixture.test";
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");

function chunk(type, payload = Buffer.alloc(0)) {
  const data = Buffer.concat([Buffer.from(type), payload]);
  const bytes = Buffer.alloc(data.length + 8);
  bytes.writeUInt32BE(payload.length);
  data.copy(bytes, 4);
  bytes.writeUInt32BE(crc32(data), bytes.length - 4);
  return bytes;
}
const image = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", Buffer.from("00000001000000010802000000", "hex")),
  chunk("IDAT", deflateSync(Buffer.from([0, 20, 200, 60]))), chunk("IEND")]);

test("close-friend stories and profile covers use owned media and scoped access", { timeout: 25_000 }, async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
    assert.ok(root.startsWith(join(tmpdir(), "chatty-stories-test-")));
    await rm(root, { recursive: true, force: true });
  });
  async function call(path, { token, cookie, body, method = body ? "POST" : "GET", status = 200, range } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, signal: AbortSignal.timeout(7000), body: body && JSON.stringify(body), headers: {
        "Content-Type": "application/json", Origin: process.env.CLIENT_URL, "X-Chatty-Media": "1",
        ...fixtureHeaders(token), ...(cookie && { Cookie: cookie }), ...(range && { Range: range })
      }
    });
    assert.equal(response.status, status, path);
    return response;
  }
  const account = (name) => call("/auth/register", { body: { name, email: randomUUID() + "@fixture.test", password: randomUUID() }, status: 201 })
    .then((response) => fixtureJson(response));
  const [alice, bob, other] = await Promise.all(["Alice", "Bob", "Other"].map(account));
  const cookie = async (account) => mediaCookieHeader(
    await call("/media/session", { token: account.token, method: "POST", status: 204 }), account.token);
  const bobCookie = await cookie(bob);
  const otherCookie = await cookie(other);
  const { chat } = await (await call("/chats/direct", { token: alice.token, body: { userId: bob.user.id }, status: 201 })).json();
  const publishPhoto = async (token) => (await (await call("/uploads", { token, status: 201,
    body: { kind: "media", mimeType: "image/png", fileName: "fixture.png", dataUrl: "data:image/png;base64," + image.toString("base64") } })).json()).file.id;
  await call("/contacts/" + bob.user.id, { token: alice.token, body: {}, status: 202 });
  await call("/contacts/" + alice.user.id, { token: bob.token, body: { action: "accept" }, method: "PATCH" });
  const close = (value) => call(`/contacts/${bob.user.id}/close`, { token: alice.token, body: { close: value }, method: "PATCH", status: 204 });
  await close(true);
  const photo = await publishPhoto(alice.token);
  const { story } = await (await call("/users/stories", { token: alice.token, status: 201,
    body: { content: "", private: false, closeOnly: true, isStatus: false, attachmentId: photo } })).json();
  assert.equal(story.attachmentId, undefined);
  await call("/messages", { token: alice.token, status: 409, body: {
    chatId: chat.id, clientMessageId: randomUUID(), content: "fixture.png", attachmentId: photo, type: "IMAGE"
  } });
  const mediaPath = `/media/stories/${story.id}`;
  await call(mediaPath, { status: 401 });
  await call(mediaPath, { cookie: otherCookie, status: 404 });
  const bytes = await call(mediaPath, { cookie: bobCookie, range: "bytes=0-7", status: 206 });
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), image.subarray(0, 8));
  const views = `/users/stories/${story.id}/views`;
  await call(views, { token: bob.token, body: { reaction: "HEART" }, status: 204 });
  await call(views, { token: bob.token, status: 404 });
  const list = await (await call(views, { token: alice.token })).json();
  assert.equal(list.entries[0].viewerId, bob.user.id);
  assert.equal(list.entries[0].reaction, "HEART");
  await close(false);
  await call(mediaPath, { cookie: bobCookie, status: 404 });
  await call(views, { token: bob.token, body: { reaction: "WOW" }, status: 404 });
  await close(true);
  await prisma.story.update({ where: { id: story.id }, data: { expiresAt: new Date(0) } });
  await call(mediaPath, { cookie: bobCookie, status: 404 });

  const cover = await publishPhoto(alice.token);
  await call("/users/cover", { token: other.token, body: { attachmentId: cover }, method: "PUT", status: 409 });
  await call("/users/cover", { token: alice.token, body: { attachmentId: cover }, method: "PUT" });
  const coverPath = `/media/covers/${alice.user.id}`;
  await call(coverPath, { cookie: otherCookie, status: 404 });
  assert.deepEqual(Buffer.from(await (await call(coverPath, { cookie: bobCookie })).arrayBuffer()), image);
  await call(`/users/block/${alice.user.id}`, { token: bob.token, body: {} });
  await call(coverPath, { cookie: bobCookie, status: 404 });
});

test("QR encoding uses a pinned local module", async () => {
  const { qrcode } = await import("../../frontend/src/vendor/qrcode.mjs");
  const code = qrcode(0, "M");
  code.addData("https://chatty.example/chat?contact=23&username=someone", "Byte");
  code.make();
  const size = code.getModuleCount();
  assert.ok(size > 20);
  assert.equal(code.isDark(0, 0), true);
  assert.equal(code.isDark(1, 1), false);
});
