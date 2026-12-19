
import dotenv from "dotenv";

dotenv.config({ quiet: true });

const required = ["DATABASE_URL", "JWT_SECRET"] as const;

for (const key of required) {
  if (!process.env[key]?.trim()) {
    throw new Error(`Missing environment variable: ${key}`);
  }
}

const isProduction = process.env.NODE_ENV === "production";

const secret = process.env.JWT_SECRET!;
const port = Number(process.env.PORT || 5000);
const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid integer between 1 and 65535");
}

if (
  isProduction &&
  (
    Buffer.byteLength(secret) < 32 ||
    /^(change|replace|your|development|example)[_-]/i.test(secret)
  )
) {
  throw new Error("JWT_SECRET must be a strong production signing key");
}

if (isProduction && !process.env.CLIENT_URL?.trim()) {
  throw new Error("CLIENT_URL is required in production");
}

let parsedClientUrl: URL;

try {
  parsedClientUrl = new URL(clientUrl);
} catch {
  throw new Error("CLIENT_URL must be a valid URL");
}

if (!["http:", "https:"].includes(parsedClientUrl.protocol)) {
  throw new Error("CLIENT_URL must use HTTP or HTTPS");
}

if (isProduction && parsedClientUrl.protocol !== "https:") {
  throw new Error("CLIENT_URL must use HTTPS in production");
}

export const config = {
  port,
  clientUrl,
  jwtSecret: secret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  isProduction
};
