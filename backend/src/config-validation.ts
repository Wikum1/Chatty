import { createECDH, createHash } from "node:crypto";
import { accessSync, constants, lstatSync, realpathSync, statSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import express from "express";
import { z } from "zod";

export function validateTrustedProxy(value: string | undefined) {
  if (!value?.trim() || value.trim() === "false") return false;
  const addresses = value.split(",").map((address) => address.trim());
  try {
    for (const address of addresses) {
      if (!["loopback", "linklocal", "uniquelocal"].includes(address) && !isIP(address.split("/")[0])) {
        throw Error();
      }
    }
    // Use the same compiler as the application's Express trust policy.
    express().set("trust proxy", addresses);
  } catch {
    throw new Error("TRUSTED_PROXY must contain trusted IP addresses, subnets or Express network names");
  }
  return addresses;
}

export function canonicalKey(value: string, length: number) {
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length && bytes.toString("base64url") === value ? bytes : undefined;
}

export function validateMfaKey(value: string | undefined) {
  if (!value?.trim()) return null;
  const key = canonicalKey(value.trim(), 32);
  if (!key) throw new Error("CHATTY_MFA_ENCRYPTION_KEY must be a base64url-encoded 32-byte key");
  return key;
}

function iceUrls(value: string, name: string, turn: boolean) {
  if (!value.trim()) return [];
  return value.split(",").map((entry) => {
    const url = entry.trim();
    const match = /^(stuns?|turns?):(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::(\d+))?(\?transport=(udp|tcp))?$/i.exec(url);
    if (match) {
      const [, scheme, host, port, transport, protocol] = match;
      const validHost = host.startsWith("[")
        ? isIP(host.slice(1, -1)) === 6
        : isIP(host) === 4 || /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.?$/i.test(host) && !/^[\d.]+$/.test(host);
      if (validHost && scheme.toLowerCase().startsWith(turn ? "turn" : "stun") &&
        (!port || (Number(port) >= 1 && Number(port) <= 65535)) &&
        (!transport || (turn && (scheme.toLowerCase() !== "turns" || protocol.toLowerCase() === "tcp")))) return url;
    }
    throw new Error(`${name} must contain valid comma-separated ICE server URLs`);
  });
}

export function validateIce(env: NodeJS.ProcessEnv) {
  const stun = iceUrls(env.CHATTY_STUN_URLS ?? "stun:stun.l.google.com:19302", "CHATTY_STUN_URLS", false);
  const turn = iceUrls(env.CHATTY_TURN_URLS ?? "", "CHATTY_TURN_URLS", true);
  const turnSecret = env.CHATTY_TURN_SECRET;
  const relay = env.CHATTY_TURN_RELAY_ONLY?.trim() || "false";
  if (relay !== "true" && relay !== "false") throw new Error("CHATTY_TURN_RELAY_ONLY must be true or false");
  if (turnSecret && (!turnSecret.trim() || /[\x00-\x1f\x7f]/.test(turnSecret))) {
    throw new Error("CHATTY_TURN_SECRET must be a nonblank REST authentication secret");
  }
  if (Boolean(turn.length) !== Boolean(turnSecret) || (relay === "true" && !turn.length)) {
    throw new Error("CHATTY_TURN_URLS and CHATTY_TURN_SECRET are required together and for relay-only calling");
  }
  return { stun, turn, turnSecret, relayOnly: relay === "true" };
}

export function validateUploadDir(value: string | undefined, production = false) {
  const directory = value || "uploads";
  if (production && (!value || !path.isAbsolute(value))) {
    throw new Error("CHATTY_UPLOAD_DIR must be an explicit absolute private storage directory in production");
  }
  try {
    if (!directory.trim() || /[\x00-\x1f\x7f]/.test(directory)) throw Error();
    const root = path.resolve(directory);
    if (root === path.parse(root).root) throw Error();
    if (process.platform === "win32" && root.slice(path.parse(root).root.length).split(path.sep).some((part) =>
      /[<>:"|?*]|[ .]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw Error();
    if (production) {
      // Check link traversal separately from canonicalization. Windows may
      // expand an ordinary 8.3 short name into its long name.
      let directory = root;
      while (true) {
        if (!lstatSync(directory).isDirectory()) throw Error();
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
      const actual = realpathSync.native(root);
      const project = realpathSync.native(path.resolve(import.meta.dirname, "../.."));
      const within = (parent: string, child: string) => {
        const relative = path.relative(parent, child);
        return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
      };
      const info = statSync(actual);
      if (within(project, actual) || within(actual, project) ||
        !info.isDirectory() || (process.platform === "win32" && actual.startsWith("\\\\")) ||
        (process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0))) throw Error();
      accessSync(actual, constants.W_OK | constants.X_OK);
      return actual;
    }
    // Missing directories can be created lazily by attachment storage.
    let parent = root;
    while (true) {
      try {
        if (!statSync(parent).isDirectory()) throw Error();
        accessSync(parent, constants.W_OK | constants.X_OK);
        return root;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const next = path.dirname(parent);
        if (next === parent) throw error;
        parent = next;
      }
    }
  } catch {
    if (production) throw new Error("CHATTY_UPLOAD_DIR must be an existing, writable, private local directory outside the project in production");
    throw new Error("CHATTY_UPLOAD_DIR must be a writable directory or a path that can be created");
  }
}

export function validateUploadLimits(env: NodeJS.ProcessEnv) {
  function integer(name: string, fallback: number, minimum: number, maximum: number) {
    const raw = env[name] || String(fallback);
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
    }
    return value;
  }
  return {
    minFreeBytes: integer("CHATTY_UPLOAD_MIN_FREE_BYTES", 256 * 1024 * 1024, 0, Number.MAX_SAFE_INTEGER),
    concurrency: integer("CHATTY_UPLOAD_CONCURRENCY", 2, 1, 8)
  };
}

const validModel = /^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)?$/i;
const validApiKey = (key: string | undefined): key is string => !!key && /^[\x21-\x7e]+$/.test(key);
const email = z.email();

export function validateAi(env: NodeJS.ProcessEnv) {
  const provider = env.CHATTY_AI_PROVIDER?.trim().toLowerCase();
  if (!provider) return null;
  if (provider !== "gemini" && provider !== "groq") {
    throw new Error("CHATTY_AI_PROVIDER must be gemini or groq");
  }
  const prefix = provider === "gemini" ? "GEMINI" : "GROQ";
  const key = env[`${prefix}_API_KEY`]?.trim();
  const model = env[`${prefix}_MODEL`]?.trim();
  if (!validApiKey(key) || !model || !validModel.test(model)) {
    throw new Error(`${prefix}_API_KEY and ${prefix}_MODEL must be valid when ${provider} is selected`);
  }
  const speechModel = env.GROQ_TRANSCRIPTION_MODEL?.trim() || "whisper-large-v3";
  const imageModel = env.GEMINI_IMAGE_MODEL?.trim();
  if (provider === "groq" && !validModel.test(speechModel)) {
    throw new Error("GROQ_TRANSCRIPTION_MODEL must be a valid model identifier");
  }
  if (provider === "gemini" && imageModel && !/^[a-z0-9_.-]+$/i.test(imageModel)) {
    throw new Error("GEMINI_IMAGE_MODEL must be a valid model identifier");
  }
  return { provider, key, model, speechModel, imageModel, imageGeneration: provider === "gemini" && !!imageModel } as const;
}

export function validateAccountMail(env: NodeJS.ProcessEnv, clientUrl: string) {
  const key = env.CHATTY_MAIL_API_KEY?.trim();
  const from = env.CHATTY_MAIL_FROM?.trim();
  if (!key && !from) return null;
  const sender = from && /^(?:[^<>]+<([^<>]+)>|([^<>]+))$/.exec(from);
  const address = sender && (sender[1] ?? sender[2]).trim();
  if (!validApiKey(key) || !from || /[\x00-\x1f\x7f]/.test(from) ||
    !address || !email.safeParse(address).success) {
    throw new Error("CHATTY_MAIL_API_KEY and CHATTY_MAIL_FROM must contain a valid key and sender address");
  }
  const base = new URL(clientUrl);
  if (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))) {
    throw new Error("CHATTY_MAIL_FROM requires an HTTPS CLIENT_URL or local development origin");
  }
  return { key, from, base };
}

export const hashPushValue = (value: string) => createHash("sha256").update(value).digest("hex");
export type PushConfiguration = { subject: string; publicKey: string; privateKey: string; keyHash: string };

export function validateVapid(env: NodeJS.ProcessEnv): PushConfiguration | null {
  const subject = env.CHATTY_VAPID_SUBJECT?.trim() ?? "";
  const publicKey = env.CHATTY_VAPID_PUBLIC_KEY?.trim() ?? "";
  const privateKey = env.CHATTY_VAPID_PRIVATE_KEY?.trim() ?? "";
  if (!subject && !publicKey && !privateKey) return null;
  try {
    const contact = new URL(subject);
    if (!["mailto:", "https:"].includes(contact.protocol) || contact.username || contact.password ||
      /[\s\x00-\x1f\x7f]/.test(subject) ||
      (contact.protocol === "https:" && !/^https:\/\/[^/\\?#]+/i.test(subject)) ||
      (contact.protocol === "mailto:" && (contact.search || contact.hash || !email.safeParse(contact.pathname).success))) throw Error();
    const privateBytes = canonicalKey(privateKey, 32);
    const publicBytes = canonicalKey(publicKey, 65);
    if (!privateBytes || !publicBytes) throw Error();
    const curve = createECDH("prime256v1");
    curve.setPrivateKey(privateBytes);
    if (!curve.getPublicKey().equals(publicBytes)) throw Error();
    return { subject, publicKey, privateKey, keyHash: hashPushValue(publicKey) };
  } catch {
    throw new Error("Web Push requires a valid CHATTY_VAPID_SUBJECT and matching P-256 CHATTY_VAPID_PUBLIC_KEY and CHATTY_VAPID_PRIVATE_KEY");
  }
}
