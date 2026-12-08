import assert from "node:assert/strict";
import test from "node:test";
import { openArchive, parseArchive, sealArchive } from "../../frontend/src/lib/chat-archive-format.ts";

test("a chat backup round trips files and rejects the wrong identity, passphrase and altered ciphertext", async () => {
  const identity = JSON.stringify(["https://chatty.fixture.test", 32, "2026-01-01T00:00:00Z"]);
  const password = "Disposable fixture passphrase";
  const archive = { title: "Fixture conversation", createdAt: "2026-01-04T12:01:00.000Z", messages: [{
    id: 5, sender: "Fixture peer", createdAt: "2026-01-03T01:00:00.000Z", content: "Sensitive fixture text",
    attachment: { fileName: "sample.txt", mimeType: "text/plain", size: 4, data: "dGVzdA==" }
  }] };
  const [file, repeat] = await Promise.all([sealArchive(archive, password, identity), sealArchive(archive, password, identity)]);
  assert.deepEqual(await openArchive(file, password, identity), archive);
  const bytes = new Uint8Array(await file.arrayBuffer());
  assert.ok(!new TextDecoder().decode(bytes).includes(archive.messages[0].content));
  assert.notDeepEqual(bytes, new Uint8Array(await repeat.arrayBuffer()));
  await assert.rejects(openArchive(file, password, identity.replace("32", "33")), /could not be unlocked/);
  await assert.rejects(openArchive(file, "Another fixture passphrase", identity), /could not be unlocked/);
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(openArchive(new Blob([bytes]), password, identity), /could not be unlocked/);
  assert.throws(() => parseArchive({ ...archive, messages: [...archive.messages, ...archive.messages] }), /invalid message/);
});
