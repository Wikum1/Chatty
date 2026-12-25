
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";
import { isIP } from "node:net";
import {
  validateAccountMail, validateAi, validateIce, validateMfaKey,
  validateTrustedProxy, validateUploadDir, validateUploadLimits, validateVapid,
} from "./config-validation.js";

dotenv.config({ quiet: true });

// Required environment variables
const required = ["DATABASE_URL", "JWT_SECRET"] as const;

for (const key of required) {
  if (!process.env[key]?.trim()) {
    throw new Error(`Missing environment variable: ${key}`);
  }
}

// Environment mode
const nodeEnv = process.env.NODE_ENV || "development";

if (!["development", "test", "production"].includes(nodeEnv)) {
  throw new Error("NODE_ENV must be development, test or production");
}

const isProduction = nodeEnv === "production";
const bindHost = process.env.CHATTY_BIND_HOST?.trim() || (isProduction ? "127.0.0.1" : undefined);
if (bindHost && !isIP(bindHost)) {
  throw new Error("CHATTY_BIND_HOST must be an IP address");
}
if (isProduction && bindHost !== "127.0.0.1" && bindHost !== "::1") {
  throw new Error("CHATTY_BIND_HOST must be 127.0.0.1 or ::1 in production");
}

// Server port
const rawPort = process.env.PORT || "5000";
const port = Number(rawPort);

if (!/^\d+$/.test(rawPort) || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid integer between 1 and 65535");
}

// Database configuration
let databaseUrl: URL;

try {
  databaseUrl = new URL(process.env.DATABASE_URL!);
  decodeURIComponent(databaseUrl.username);
  decodeURIComponent(databaseUrl.password);
  decodeURIComponent(databaseUrl.pathname);
  // MySQL is a non-special scheme for URL parsing, so check the host separately.
  new URL(`http://${databaseUrl.host}`);
} catch {
  throw new Error("DATABASE_URL must be a valid MySQL connection URL");
}

if (
  databaseUrl.protocol !== "mysql:" ||
  !/^mysql:\/\/[^/\s#?\\]+\/[^/\s#?\\]+(?:\?[^\s#\\]*)?$/i.test(process.env.DATABASE_URL!) ||
  !databaseUrl.hostname ||
  !databaseUrl.username ||
  !/^\/[^/]+$/.test(databaseUrl.pathname)
) {
  throw new Error("DATABASE_URL must contain valid MySQL connection details");
}

if (
  databaseUrl.port &&
  (
    !Number.isInteger(Number(databaseUrl.port)) ||
    Number(databaseUrl.port) < 1 ||
    Number(databaseUrl.port) > 65535
  )
) {
  throw new Error("DATABASE_URL contains an invalid port");
}

// JWT signing secret
const secret = process.env.JWT_SECRET!;

if (
  isProduction &&
  (
    Buffer.byteLength(secret) < 32 ||
    /^(change|replace|your|development|example)[_-]/i.test(secret)
  )
) {
  throw new Error("JWT_SECRET must be a strong production signing key");
}

// JWT expiration
const jwtExpiresIn = process.env.JWT_EXPIRES_IN || "7d";

try {
  const token = jwt.sign({}, "configuration-validation-only", {
    expiresIn: jwtExpiresIn as SignOptions["expiresIn"],
  });

  const claims = jwt.decode(token);

  if (
    !claims ||
    typeof claims === "string" ||
    !Number.isSafeInteger(claims.exp) ||
    !Number.isSafeInteger(claims.iat) ||
    !Number.isFinite(new Date(claims.exp! * 1000).getTime()) ||
    claims.exp! <= claims.iat!
  ) {
    throw new Error("Invalid expiration");
  }
} catch {
  throw new Error("JWT_EXPIRES_IN must be a valid positive duration");
}

// Client origin
if (isProduction && !process.env.CLIENT_URL?.trim()) {
  throw new Error("CLIENT_URL is required in production");
}

const rawClientUrl =
  process.env.CLIENT_URL || "http://localhost:3000";

let parsedClientUrl: URL;

try {
  parsedClientUrl = new URL(rawClientUrl);
} catch {
  throw new Error("CLIENT_URL must be a valid URL");
}

if (!["http:", "https:"].includes(parsedClientUrl.protocol)) {
  throw new Error("CLIENT_URL must use HTTP or HTTPS");
}

if (
  !/^https?:\/\/[^/?#\\\s@]+\/?$/i.test(rawClientUrl) ||
  parsedClientUrl.port === "0" ||
  parsedClientUrl.username ||
  parsedClientUrl.password ||
  parsedClientUrl.pathname !== "/" ||
  parsedClientUrl.search ||
  parsedClientUrl.hash
) {
  throw new Error("CLIENT_URL must contain only the application origin");
}

if (isProduction && parsedClientUrl.protocol !== "https:") {
  throw new Error("CLIENT_URL must use HTTPS in production");
}

const clientUrl = parsedClientUrl.origin;

const trustedProxy = validateTrustedProxy(process.env.TRUSTED_PROXY);
if (isProduction && (!trustedProxy || trustedProxy.length !== 1 || trustedProxy[0] !== bindHost)) {
  throw new Error("TRUSTED_PROXY must explicitly name the same loopback IP as CHATTY_BIND_HOST in production");
}
const ice = validateIce(process.env);
const uploadDir = validateUploadDir(process.env.CHATTY_UPLOAD_DIR, isProduction);
const uploadLimits = validateUploadLimits(process.env);
validateMfaKey(process.env.CHATTY_MFA_ENCRYPTION_KEY);
validateAi(process.env);
validateAccountMail(process.env, clientUrl);
validateVapid(process.env);

// Export application configuration
export const config = {
  port,
  bindHost,
  clientUrl,
  jwtSecret: secret,
  jwtExpiresIn,
  isProduction,
  nodeEnv,
  trustedProxy,
  ice,
  uploadDir,
  uploadLimits,
};
