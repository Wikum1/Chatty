import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError } from "../utils/api-error.js";
import { validateMfaKey } from "../config-validation.js";

const base32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const period = 30_000;

function encodeBase32(bytes: Buffer) {
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) { bits -= 5; output += base32[(buffer >>> bits) & 31]; }
  }
  return bits ? output + base32[(buffer << (5 - bits)) & 31] : output;
}

function key() {
  try {
    const key = validateMfaKey(process.env.CHATTY_MFA_ENCRYPTION_KEY);
    if (key) return key;
  } catch {}
  throw new ApiError(503, "MFA_UNAVAILABLE", "Authenticator setup is unavailable. Contact your Chatty administrator.");
}

export function totpKeyReady() {
  try { key(); return true; } catch { return false; }
}

export function createAuthenticator(userId: number, email: string) {
  const secret = randomBytes(20);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  cipher.setAAD(Buffer.from(`chatty-totp:${userId}`));
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  const encrypted = Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url");
  const setupKey = encodeBase32(secret);
  const params = new URLSearchParams({ secret: setupKey, issuer: "Chatty", algorithm: "SHA1", digits: "6", period: "30" });
  return { encrypted, setupKey, uri: `otpauth://totp/Chatty:${encodeURIComponent(email)}?${params}` };
}

export function authenticatorCode(secret: Buffer, step: number, digits = 6) {
  // RFC 6238 uses the RFC 4226 HMAC dynamic truncation with a time-step counter.
  const movingFactor = Buffer.alloc(8);
  movingFactor.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", secret).update(movingFactor).digest();
  const offset = digest.at(-1)! & 15;
  const decimal = (digest.readUInt32BE(offset) & 0x7fffffff) % (10 ** digits);
  return String(decimal).padStart(digits, "0");
}

export function matchAuthenticator(userId: number, encrypted: string, value: string, lastStep: number, now = Date.now()) {
  const bytes = Buffer.from(encrypted, "base64url");
  const encryptionKey = key();
  let secret: Buffer;
  try {
    if (bytes.length !== 48) throw Error("Invalid ciphertext");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`chatty-totp:${userId}`));
    decipher.setAuthTag(bytes.subarray(12, 28));
    secret = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
  } catch {
    throw new ApiError(503, "MFA_UNAVAILABLE", "The authenticator is temporarily unavailable. You can try a recovery code.");
  }
  if (!/^\d{6}$/.test(value)) return null;
  const current = Math.floor(now / period);
  const code = Buffer.from(value);
  for (const step of [current, current - 1, current + 1]) {
    if (step > lastStep && timingSafeEqual(code, Buffer.from(authenticatorCode(secret, step)))) return step;
  }
  return null;
}
