import { fixtureHeaders, fixtureJson } from "./browser-session-fixture.mjs";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";

const database = new URL(process.env.CHATTY_TEST_DATABASE_URL ?? "mysql://invalid");
assert.match(database.pathname, /^\/chatty_attachment_test_[a-z0-9_]+$/, "Use disposable MySQL");
const uploadPrefix = join(tmpdir(), "chatty-ai-media-");
const uploadDirectory = await mkdtemp(uploadPrefix);
process.env.CHATTY_UPLOAD_DIR = uploadDirectory;
process.env.DATABASE_URL = database.href;
process.env.JWT_SECRET = randomBytes(48).toString("hex");
process.env.CHATTY_AI_PROVIDER = "";
const { app } = await import("../dist/app.js");
const { prisma } = await import("../dist/prisma.js");
const { createAiRouter } = await import("../dist/routes/ai.routes.js");
const { createAiProvider } = await import("../dist/services/ai-provider.js");
const { errorHandler } = await import("../dist/middleware/errorHandler.js");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQOWEDAAIMARnCU1pTAAAAAElFTkSuQmCC", "base64");
const audio = Buffer.alloc(844, 128);
Buffer.from("524946464403000057415645666d74201000000001000100401f0000401f0000010008006461746120030000", "hex").copy(audio);
const notes = Buffer.from("Only this selected document should reach the provider.");

test("AI voice, images, documents and stickers enforce consent, ownership and byte limits", { timeout: 45_000 }, async (t) => {
  const requests = [];
  let asset = png;
  const provider = createAiProvider({
    CHATTY_AI_PROVIDER: "gemini", GEMINI_API_KEY: "fixture-key", GEMINI_MODEL: "text-fixture", GEMINI_IMAGE_MODEL: "image-fixture"
  }, async (url, request) => {
    assert.equal(request.headers["x-goog-api-key"], "fixture-key");
    assert.equal(request.redirect, "error");
    const body = JSON.parse(request.body);
    requests.push({ url, body });
    const source = body.contents[0].parts[0];
    let part;
    if (url.includes("image-fixture")) {
      assert.deepEqual(body.generationConfig.responseModalities, ["IMAGE"]);
      assert.match(source.text, /sticker/);
      part = { inlineData: { data: asset.toString("base64"), mimeType: "image/png" } };
    } else if (source.inlineData?.mimeType === "audio/wav") {
      assert.deepEqual(Buffer.from(source.inlineData.data, "base64"), audio);
      assert.match(body.systemInstruction.parts[0].text, /Tamil/);
      part = { text: JSON.stringify({ status: "ok", text: "வணக்கம்" }) };
    } else {
      assert.ok(source.inlineData.mimeType === "image/png" || source.inlineData.mimeType === "text/plain");
      assert.deepEqual(Buffer.from(source.inlineData.data, "base64"), source.inlineData.mimeType === "image/png" ? png : notes);
      assert.match(body.systemInstruction.parts[0].text, /Sinhala/);
      part = { text: "පරීක්ෂණ සාරාංශය" };
    }
    return Response.json({ candidates: [{ content: { parts: [part] }, finishReason: "STOP" }] });
  });

  const fixture = express();
  fixture.use("/api/mock", express.json(), createAiRouter(provider));
  fixture.use(errorHandler);
  fixture.use(app);
  const server = createServer(fixture).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((done) => server.close(done));
    await prisma.$disconnect();
    assert.ok(uploadDirectory.startsWith(uploadPrefix));
    await rm(uploadDirectory, { recursive: true, force: true });
  });

  async function api(path, { token, body, status = 200, method = body ? "POST" : "GET" } = {}) {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, { method, signal: AbortSignal.timeout(12000),
      headers: { "Content-Type": "application/json", ...fixtureHeaders(token) }, body: body && JSON.stringify(body) });
    const result = await fixtureJson(response);
    assert.equal(response.status, status, path + " " + (result?.code ?? ""));
    return result;
  }

  const account = (name) => api("/auth/register", { body: { name, email: randomUUID() + "@fixture.test", password: randomUUID() }, status: 201 });
  const alice = await account("AI owner");
  const bob = await account("AI peer");
  const stranger = await account("AI stranger");
  const upload = (bytes, mimeType, fileName, kind) => api("/uploads", { token: alice.token, status: 201,
    body: { dataUrl: "data:" + mimeType + ";base64," + bytes.toString("base64"), mimeType, fileName, kind } }).then(({ file }) => file.id);
  const voice = await upload(audio, "audio/wav", "recording.wav", "voice");
  const file = await upload(notes, "text/plain", "private-notes.txt", "document");
  const photo = await upload(png, "image/png", "private-photo.png", "media");
  const base = { consent: true, provider: "gemini" };
  assert.deepEqual(await api("/mock/status?capabilities=1", { token: alice.token }),
    { provider: "gemini", voice: true, files: true, stickers: true });

  const spoken = { ...base, attachmentId: voice, language: "ta" };
  await api("/mock/assistant-voice", { token: alice.token, body: { ...spoken, consent: false }, status: 400 });
  await api("/mock/assistant-voice", { token: stranger.token, body: spoken, status: 404 });
  const document = { ...base, language: "si", task: "document", source: { kind: "upload", attachmentId: file } };
  await api("/mock/files", { token: stranger.token, body: document, status: 404 });
  assert.equal(requests.length, 0);
  assert.equal((await api("/mock/assistant-voice", { token: alice.token, body: spoken })).text, "வணக்கம்");
  assert.equal((await api("/mock/files", { token: alice.token, body: document })).text, "පරීක්ෂණ සාරාංශය");
  const { chat } = await api("/chats/direct", { token: alice.token, body: { userId: bob.user.id }, status: 201 });
  const { message } = await api("/messages", { token: alice.token, status: 201, body: { chatId: chat.id, attachmentId: photo, type: "IMAGE", content: "private caption" } });
  const vision = { ...base, language: "si", task: "image", source: { kind: "chat", chatId: chat.id, messageId: message.id } };
  await api("/mock/files", { token: stranger.token, body: vision, status: 404 });
  assert.equal((await api("/mock/files", { token: bob.token, body: vision })).text, "පරීක්ෂණ සාරාංශය");

  const generation = { ...base, prompt: "A happy original cloud", language: "en" };
  await api("/mock/sticker", { token: alice.token, body: { ...generation, consent: false }, status: 400 });
  const sticker = await api("/mock/sticker", { token: alice.token, body: generation });
  assert.equal(sticker.fileName, "chatty-sticker.png");
  assert.equal(sticker.dataUrl, "data:image/png;base64," + png.toString("base64"));
  asset = Buffer.from("an invalid image");
  await api("/mock/sticker", { token: alice.token, body: generation, status: 502 });
  assert.ok(!JSON.stringify(requests).includes("private caption"));
  assert.ok(!JSON.stringify(requests).includes("private-notes.txt"));
});
