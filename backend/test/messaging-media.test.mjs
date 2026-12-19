import { fixtureHeaders, fixtureJson, mediaCookieHeader } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CLIENT_URL = "http://localhost:3000";
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { maintainMessages } = await import("../dist/services/scheduled-messages.service.js");
const { cleanupAttachments } = await import("../dist/services/attachment-cleanup.js");

test("scheduled media and sticker packs enforce ownership and keep shared media available", { timeout: 30000 }, async (t) => {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
  });

  async function call(path, { actor, body, cookie, method = body ? "POST" : "GET", status = 200, media } = {}) {
    const reply = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, {
      method, signal: AbortSignal.timeout(7500), headers: { "Content-Type": "application/json", Origin: process.env.CLIENT_URL,
        "X-Chatty-Media": "1", ...fixtureHeaders(actor?.token), ...(cookie && { Cookie: cookie }) },
      body: body && JSON.stringify(body)
    });
    assert.equal(reply.status, status, path);
    return media ? reply : status === 204 ? null : fixtureJson(reply);
  }

  const account = (name) => call("/auth/register", { body: { name, email: randomUUID() + "@fixture.test", password: randomUUID() }, status: 201 });
  const [alice, bob, outsider] = await Promise.all(["Media author", "Media peer", "Media outsider"].map(account));
  const session = async (actor) => mediaCookieHeader(
    await call("/media/session", { actor, method: "POST", media: true, status: 204 }), actor.token);
  const [aliceCookie, bobCookie, outsiderCookie] = await Promise.all([alice, bob, outsider].map(session));
  const { chat } = await call("/chats/direct", { actor: alice, body: { userId: bob.user.id }, status: 201 });
  const gif = "R0lGODlhAQABAIABAAAAAP///yH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
  const upload = async (actor) => (await call("/uploads", { actor, status: 201, body: {
    kind: "media", mimeType: "image/gif", fileName: "fixture.gif", dataUrl: "data:image/gif;base64," + gif
  } })).file.id;

  const pack = (await call("/stickers", { actor: alice, body: { name: "Fixture pack" }, status: 201 })).pack;
  const image = await upload(alice);
  await call("/stickers/" + pack.id, { actor: bob, body: { attachmentId: image, label: "not hers" }, status: 404 });
  const sticker = (await call("/stickers/" + pack.id, { actor: alice, body: { attachmentId: image, label: "Waving" }, status: 201 })).sticker;
  assert.deepEqual((await call("/stickers", { actor: bob })).packs, []);
  await call("/media/stickers/" + sticker.id, { cookie: bobCookie, media: true, status: 404 });
  assert.equal(Buffer.from(await (await call("/media/stickers/" + sticker.id, { cookie: aliceCookie, media: true })).arrayBuffer()).toString("base64"), gif);
  const card = JSON.stringify({ kind: "image-sticker", label: "Waving" });
  const sendSticker = (actor, status) => call("/messages", { actor, status, body: { chatId: chat.id, content: card, type: "IMAGE", attachmentId: image } });
  await sendSticker(bob, 409);
  const first = (await sendSticker(alice, 201)).message;
  await sendSticker(alice, 201);
  await call("/stickers/" + pack.id, { actor: alice, method: "DELETE", status: 204 });
  await cleanupAttachments({ dryRun: true });
  await sendSticker(alice, 409);
  await call("/media/stickers/" + sticker.id, { cookie: aliceCookie, media: true, status: 404 });
  const stickerMessage = await call("/media/messages/" + first.id, { cookie: bobCookie, media: true });
  assert.equal(stickerMessage.headers.get("content-type"), "image/gif");
  assert.equal(Buffer.from(await stickerMessage.arrayBuffer()).toString("base64"), gif);
  await call("/media/messages/" + first.id, { cookie: outsiderCookie, media: true, status: 404 });

  const scheduledPath = "/chats/" + chat.id + "/scheduled";
  const sentFile = await upload(alice);
  const sendAt = new Date(Date.now() + 120000).toISOString();
  const payload = { id: randomUUID(), content: "Scheduled GIF", type: "IMAGE", sendAt, attachmentId: sentFile };
  await call(scheduledPath, { actor: bob, body: payload, status: 409 });
  const [created, repeated] = await Promise.all([alice, alice].map((actor) => call(scheduledPath, { actor, body: payload, status: 201 })));
  assert.deepEqual(created.item, repeated.item);
  assert.equal(created.item.requestHash, undefined);
  assert.equal(created.item.attachment.mimeType, "image/gif");
  await call("/messages", { actor: alice, body: { chatId: chat.id, type: "IMAGE", attachmentId: sentFile, content: "Reserved file" }, status: 409 });
  assert.deepEqual((await call(scheduledPath, { actor: bob })).entries, []);
  await prisma.scheduledMessage.update({ where: { id: payload.id }, data: { sendAt: new Date(1) } });
  await Promise.all([maintainMessages(), maintainMessages()]);
  const delivered = await prisma.message.findMany({ where: { chatId: chat.id, content: payload.content }, include: { attachment: true } });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].attachment.id, sentFile);
  assert.equal((await call(scheduledPath, { actor: alice, body: payload, status: 201 })).item.state, "SENT");
  await call("/media/messages/" + delivered[0].id, { cookie: bobCookie, media: true });

  const cancelledFile = await upload(alice);
  const cancelled = { ...payload, id: randomUUID(), attachmentId: cancelledFile };
  await call(scheduledPath, { actor: alice, body: cancelled, status: 201 });
  await call(scheduledPath + "/" + cancelled.id, { actor: alice, method: "DELETE", body: { version: 0 } });
  assert.ok((await prisma.attachment.findUnique({ where: { id: cancelledFile } })).expiresAt <= new Date());
});
