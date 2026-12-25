import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import dotenv from "dotenv";
import webPush from "web-push";

const fixtureDir = fileURLToPath(new URL(".", import.meta.url));
const productionUploadDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "chatty-config-storage-")));
test.after(() => rmdirSync(productionUploadDir));
const fixture = {
  DATABASE_URL: "mysql://fixture:password@localhost:3306/chatty_config_fixture",
  JWT_SECRET: randomBytes(48).toString("hex"),
};
const vapid = webPush.generateVAPIDKeys();
const push = {
  CHATTY_VAPID_SUBJECT: "mailto:push@fixture.test",
  CHATTY_VAPID_PUBLIC_KEY: vapid.publicKey,
  CHATTY_VAPID_PRIVATE_KEY: vapid.privateKey,
};
const gemini = { CHATTY_AI_PROVIDER: "gemini", GEMINI_API_KEY: "synthetic", GEMINI_MODEL: "fixture" };
const groq = { CHATTY_AI_PROVIDER: "groq", GROQ_API_KEY: "synthetic", GROQ_MODEL: "fixture/model" };
const mail = { CHATTY_MAIL_API_KEY: "synthetic", CHATTY_MAIL_FROM: "Chatty <fixture@example.test>" };
const turn = {
  CHATTY_TURN_URLS: "turn:turn.fixture.test:3478?transport=udp,turns:[2001:db8::1]:5349?transport=tcp",
  CHATTY_TURN_SECRET: "synthetic-turn-secret",
};
const configUrl = new URL("../dist/config.js", import.meta.url).href;
const servicesUrl = new URL("../dist/services/", import.meta.url).href;

function load(settings = {}) {
  // A separate process exercises the real import-time checks. The cwd and
  // synthetic environment keep the local backend .env and database out of scope.
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    try {
      const { config } = await import(${JSON.stringify(configUrl)});
      const services = ${JSON.stringify(servicesUrl)};
      const { createAiProvider } = await import(services + "ai-provider.js");
      const { createAccountMailer } = await import(services + "account-mail.js");
      const { totpKeyReady } = await import(services + "account-totp.js");
      const { pushConfiguration } = await import(services + "web-push.js");
      const { stun, turn, relayOnly } = config.ice;
      console.log(JSON.stringify({
        nodeEnv: config.nodeEnv, port: config.port, bindHost: config.bindHost ?? null, clientUrl: config.clientUrl,
        jwtExpiresIn: config.jwtExpiresIn, trustedProxy: config.trustedProxy, uploadDir: config.uploadDir, uploadLimits: config.uploadLimits,
        stun, turn, relayOnly, mfa: totpKeyReady(),
        ai: createAiProvider()?.name ?? null,
        mail: !!createAccountMailer(), push: !!pushConfiguration()
      }));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  `], {
    cwd: fixtureDir,
    env: { SystemRoot: process.env.SystemRoot, ...fixture, ...settings },
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.ifError(result.error);
  return result;
}

function accepted(settings) {
  const result = load(settings);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("defaults and blank optional services start without credentials", () => {
  const config = accepted();
  assert.deepEqual(config, {
    nodeEnv: "development", port: 5000, bindHost: null, clientUrl: "http://localhost:3000", jwtExpiresIn: "7d",
    trustedProxy: false, uploadDir: path.join(fixtureDir, "uploads"),
    uploadLimits: { minFreeBytes: 256 * 1024 * 1024, concurrency: 2 },
    stun: ["stun:stun.l.google.com:19302"], turn: [], relayOnly: false,
    mfa: false, ai: null, mail: false, push: false,
  });
  const example = dotenv.parse(readFileSync(new URL("../.env.example", import.meta.url)));
  const fromExample = accepted(example);
  assert.deepEqual(fromExample.stun, []);
  assert.equal(fromExample.ai, null);
  assert.equal(fromExample.push, false);
  assert.equal(fromExample.mail, false);
});

test("production accepts normalized HTTPS origin and complete optional settings", () => {
  const config = accepted({
    NODE_ENV: "production", CLIENT_URL: "https://CHATTY.example:443/", PORT: "8443",
    JWT_EXPIRES_IN: "2h", DATABASE_URL: "mysql://fixture:p%40ss@[::1]:3306/chatty_db?connection_limit=5",
    TRUSTED_PROXY: "127.0.0.1", CHATTY_UPLOAD_DIR: productionUploadDir,
    CHATTY_UPLOAD_MIN_FREE_BYTES: "1048576", CHATTY_UPLOAD_CONCURRENCY: "3",
    CHATTY_MFA_ENCRYPTION_KEY: randomBytes(32).toString("base64url"),
    CHATTY_STUN_URLS: "stun:stun.fixture.test:3478, stuns:[::1]:5349",
    ...turn, CHATTY_TURN_RELAY_ONLY: "true", ...gemini, GEMINI_IMAGE_MODEL: "fixture-image", ...mail, ...push,
  });
  assert.equal(config.nodeEnv, "production");
  assert.equal(config.clientUrl, "https://chatty.example");
  assert.equal(config.port, 8443);
  assert.equal(config.jwtExpiresIn, "2h");
  assert.equal(config.bindHost, "127.0.0.1");
  assert.deepEqual(config.trustedProxy, ["127.0.0.1"]);
  assert.equal(config.uploadDir, productionUploadDir);
  assert.deepEqual(config.uploadLimits, { minFreeBytes: 1048576, concurrency: 3 });
  assert.equal(config.turn.length, 2);
  assert.equal(config.stun.length, 2);
  assert.equal(config.relayOnly, true);
  assert.equal(config.mfa, true);
  assert.equal(config.ai, "gemini");
  assert.equal(config.mail, true);
  assert.equal(config.push, true);
});

test("Groq, local account mail, explicit direct connections and lazy upload paths", () => {
  const config = accepted({
    NODE_ENV: "test", CLIENT_URL: "http://[::1]:3000/", TRUSTED_PROXY: "false",
    CHATTY_UPLOAD_DIR: "fixture-new-uploads/nested", ...groq, GROQ_TRANSCRIPTION_MODEL: "whisper-large-v3", ...mail,
  });
  assert.equal(config.nodeEnv, "test");
  assert.equal(config.clientUrl, "http://[::1]:3000");
  assert.equal(config.trustedProxy, false);
  assert.equal(config.uploadDir, path.join(fixtureDir, "fixture-new-uploads", "nested"));
  assert.equal(config.ai, "groq");
  assert.equal(config.mail, true);
});

const production = { NODE_ENV: "production", CLIENT_URL: "https://chatty.example", TRUSTED_PROXY: "127.0.0.1",
  CHATTY_UPLOAD_DIR: productionUploadDir };
test("explicit development bind and production IPv6 loopback are supported", () => {
  assert.equal(accepted({ CHATTY_BIND_HOST: "0.0.0.0" }).bindHost, "0.0.0.0");
  const ipv6 = accepted({ ...production, CHATTY_BIND_HOST: "::1", TRUSTED_PROXY: "::1" });
  assert.equal(ipv6.bindHost, "::1");
  assert.deepEqual(ipv6.trustedProxy, ["::1"]);
});
const invalid = [
  ["DATABASE_URL", { DATABASE_URL: "" }],
  ["JWT_SECRET", { JWT_SECRET: "" }],
  ["NODE_ENV", { NODE_ENV: "staging" }],
  ["PORT", { PORT: "65536" }],
  ["PORT", { PORT: "0x1388" }],
  ["DATABASE_URL", { DATABASE_URL: "postgres://fixture:password@localhost/chatty" }],
  ["DATABASE_URL", { DATABASE_URL: "mysql://localhost/chatty" }],
  ["DATABASE_URL", { DATABASE_URL: "mysql://fixture:password@localhost/" }],
  ["DATABASE_URL", { DATABASE_URL: "mysql://fixture:password@localhost:0/chatty" }],
  ["DATABASE_URL", { DATABASE_URL: "mysql://fixture:%ZZ@localhost/chatty" }],
  ["DATABASE_URL", { DATABASE_URL: "mysql://fixture:password@localhost/a/../chatty" }],
  ["JWT_SECRET", { ...production, JWT_SECRET: "replace_this_with_a_long_random_secret" }],
  ["JWT_SECRET", { ...production, JWT_SECRET: "short" }],
  ["JWT_EXPIRES_IN", { JWT_EXPIRES_IN: "nonsense" }],
  ["JWT_EXPIRES_IN", { JWT_EXPIRES_IN: "-1d" }],
  ["JWT_EXPIRES_IN", { JWT_EXPIRES_IN: "500ms" }],
  ["JWT_EXPIRES_IN", { JWT_EXPIRES_IN: "1000000y" }],
  ["CLIENT_URL", { NODE_ENV: "production", CLIENT_URL: "" }],
  ["CLIENT_URL", { ...production, CLIENT_URL: "http://chatty.example" }],
  ...["ftp://chatty.example", "https://user:pass@chatty.example", "https://chatty.example/path",
    "https://chatty.example/path/..", "https://chatty.example/?", "https://chatty.example/#",
    "https://chatty.example:0", "https:chatty.example"].map((CLIENT_URL) => ["CLIENT_URL", { CLIENT_URL }]),
  ["TRUSTED_PROXY", { TRUSTED_PROXY: "true" }],
  ["TRUSTED_PROXY", { TRUSTED_PROXY: "1" }],
  ["TRUSTED_PROXY", { TRUSTED_PROXY: "127.0.0.1, invalid.example" }],
  ["TRUSTED_PROXY", { TRUSTED_PROXY: "0.0.0.0/0" }],
  ["CHATTY_BIND_HOST", { CHATTY_BIND_HOST: "invalid.example" }],
  ["CHATTY_BIND_HOST", { ...production, CHATTY_BIND_HOST: "0.0.0.0" }],
  ["CHATTY_BIND_HOST", { ...production, CHATTY_BIND_HOST: "::" }],
  ["TRUSTED_PROXY", { ...production, TRUSTED_PROXY: "" }],
  ["TRUSTED_PROXY", { ...production, TRUSTED_PROXY: "false" }],
  ["TRUSTED_PROXY", { ...production, TRUSTED_PROXY: "loopback" }],
  ["TRUSTED_PROXY", { ...production, TRUSTED_PROXY: "127.0.0.0/8" }],
  ["TRUSTED_PROXY", { ...production, TRUSTED_PROXY: "127.0.0.1,192.0.2.10" }],
  ["TRUSTED_PROXY", { ...production, TRUSTED_PROXY: "::1" }],
  ["CHATTY_MFA_ENCRYPTION_KEY", { CHATTY_MFA_ENCRYPTION_KEY: "invalid" }],
  ["CHATTY_MFA_ENCRYPTION_KEY", { CHATTY_MFA_ENCRYPTION_KEY: Buffer.alloc(31).toString("base64url") }],
  ["CHATTY_STUN_URLS", { CHATTY_STUN_URLS: "stun:stun.fixture.test:3478, https://invalid.example" }],
  ["CHATTY_TURN_URLS", { ...turn, CHATTY_TURN_URLS: "turn:turn.fixture.test:65536" }],
  ["CHATTY_TURN_URLS", { ...turn, CHATTY_TURN_URLS: "turns:turn.fixture.test?transport=udp" }],
  ["CHATTY_TURN_URLS", { CHATTY_TURN_URLS: turn.CHATTY_TURN_URLS }],
  ["CHATTY_TURN_URLS", { CHATTY_TURN_SECRET: turn.CHATTY_TURN_SECRET }],
  ["CHATTY_TURN_RELAY_ONLY", { CHATTY_TURN_RELAY_ONLY: "yes" }],
  ["CHATTY_TURN_URLS", { CHATTY_TURN_RELAY_ONLY: "true" }],
  ["CHATTY_UPLOAD_DIR", { CHATTY_UPLOAD_DIR: " " }],
  ["CHATTY_UPLOAD_DIR", { CHATTY_UPLOAD_DIR: fileURLToPath(import.meta.url) }],
  ["CHATTY_UPLOAD_DIR", { CHATTY_UPLOAD_DIR: path.parse(fixtureDir).root }],
  ["CHATTY_UPLOAD_DIR", { ...production, CHATTY_UPLOAD_DIR: "" }],
  ["CHATTY_UPLOAD_DIR", { ...production, CHATTY_UPLOAD_DIR: "uploads" }],
  ["CHATTY_UPLOAD_DIR", { ...production, CHATTY_UPLOAD_DIR: fixtureDir }],
  ["CHATTY_UPLOAD_DIR", { ...production, CHATTY_UPLOAD_DIR: path.join(productionUploadDir, "missing") }],
  ["CHATTY_UPLOAD_MIN_FREE_BYTES", { CHATTY_UPLOAD_MIN_FREE_BYTES: "-1" }],
  ["CHATTY_UPLOAD_MIN_FREE_BYTES", { CHATTY_UPLOAD_MIN_FREE_BYTES: "1.5" }],
  ["CHATTY_UPLOAD_CONCURRENCY", { CHATTY_UPLOAD_CONCURRENCY: "0" }],
  ["CHATTY_UPLOAD_CONCURRENCY", { CHATTY_UPLOAD_CONCURRENCY: "9" }],
  ["CHATTY_AI_PROVIDER", { CHATTY_AI_PROVIDER: "unknown" }],
  ["GEMINI_API_KEY", { ...gemini, GEMINI_API_KEY: "" }],
  ["GEMINI_MODEL", { ...gemini, GEMINI_MODEL: "broken model" }],
  ["GEMINI_IMAGE_MODEL", { ...gemini, GEMINI_IMAGE_MODEL: "broken/model" }],
  ["GROQ_MODEL", { ...groq, GROQ_MODEL: "" }],
  ["GROQ_TRANSCRIPTION_MODEL", { ...groq, GROQ_TRANSCRIPTION_MODEL: "broken model" }],
  ["CHATTY_MAIL_FROM", { CHATTY_MAIL_API_KEY: mail.CHATTY_MAIL_API_KEY }],
  ["CHATTY_MAIL_FROM", { ...mail, CHATTY_MAIL_FROM: "invalid sender" }],
  ["CHATTY_MAIL_FROM", { ...mail, CLIENT_URL: "http://chatty.example" }],
  ["CHATTY_VAPID_SUBJECT", { CHATTY_VAPID_SUBJECT: push.CHATTY_VAPID_SUBJECT }],
  ["CHATTY_VAPID_SUBJECT", { ...push, CHATTY_VAPID_SUBJECT: "http://insecure.example" }],
  ["CHATTY_VAPID_PRIVATE_KEY", { ...push, CHATTY_VAPID_PRIVATE_KEY: webPush.generateVAPIDKeys().privateKey }],
];

for (const [index, [variable, settings]] of invalid.entries()) {
  test(`rejects invalid ${variable} (case ${index + 1})`, () => {
    const result = load(settings);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(variable), result.stderr);
    assert.ok(!result.stderr.includes(fixture.JWT_SECRET));
    assert.ok(!result.stderr.includes(fixture.DATABASE_URL));
    assert.ok(!result.stderr.includes(vapid.privateKey));
  });
}
