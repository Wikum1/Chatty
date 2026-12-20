import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { config } from "../config.js";

const publicOrigin = new URL(config.clientUrl);

function matchesPublicHost(value: string | string[] | undefined) {
  if (typeof value !== "string") return false;
  const host = value.toLowerCase();
  return host === publicOrigin.host || (!publicOrigin.port && host === publicOrigin.host + ":443");
}

// Caddy is the sole public hop and supplies one client IP and the original
// HTTPS authority. The loopback listener confines trust to the local host.
export function proxyClientAddress(req: IncomingMessage) {
  const forwardedFor = req.headers["x-forwarded-for"];
  if (req.socket.remoteAddress !== config.bindHost ||
    req.headers["x-forwarded-proto"] !== "https" ||
    !matchesPublicHost(req.headers.host) ||
    !matchesPublicHost(req.headers["x-forwarded-host"]) ||
    typeof forwardedFor !== "string" || !isIP(forwardedFor)) return undefined;
  return forwardedFor;
}
