import dotenv from "dotenv";

dotenv.config({ quiet: true });

const required = ["DATABASE_URL", "JWT_SECRET"] as const;

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Missing environment variable: ${key}`);
  }
}

const secret = process.env.JWT_SECRET!;
if (process.env.NODE_ENV === "production" &&
  (Buffer.byteLength(secret) < 32 || /^(change|replace|your|development|example)[_-]/i.test(secret))) {
  throw new Error("JWT_SECRET must be a strong production signing key");
}

export const config = {
  port: Number(process.env.PORT || 5000),
  clientUrl: process.env.CLIENT_URL || "http://localhost:3000",
  jwtSecret: secret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d"
};
