import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";
import { config } from "../config.js";

export type JwtPayload = {
  userId: number;
  email: string;
  exp?: number;
};

export function signToken(payload: JwtPayload) {
  const options: SignOptions = {
    expiresIn: config.jwtExpiresIn as SignOptions["expiresIn"],
    jwtid: randomUUID()
  };

  return jwt.sign(payload, config.jwtSecret, {
    ...options
  });
}

export function verifyToken(token: string) {
  return jwt.verify(token, config.jwtSecret) as JwtPayload;
}
