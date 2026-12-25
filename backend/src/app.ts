import { config } from "./config.js";
import cors from "cors";
import express from "express";
import { errorHandler } from "./middleware/errorHandler.js";
import { createAiRouter } from "./routes/ai.routes.js";
import { authRouter } from "./routes/auth.routes.js";
import { chatRouter } from "./routes/chat.routes.js";
import { callRouter } from "./routes/call.routes.js";
import { messageRouter } from "./routes/message.routes.js";
import { mediaRouter } from "./routes/media.routes.js";
import { uploadRouter } from "./routes/upload.routes.js";
import { userRouter } from "./routes/user.routes.js";
import { reportRouter } from "./routes/report.routes.js";
import { contactRouter } from "./routes/contact.routes.js";
import { communityRouter } from "./routes/community.routes.js";
import { folderRouter } from "./routes/folder.routes.js";
import { stickerRouter } from "./routes/sticker.routes.js";
import { adminRouter } from "./routes/admin.routes.js";
import { pushRouter } from "./routes/push.routes.js";
import {
  assertWritableService,
  readServiceStatus,
} from "./services/service-status.js";
import { ApiError } from "./utils/api-error.js";
import { rateLimit } from "./utils/rate-limit.js";
import { proxyClientAddress } from "./utils/production-proxy.js";
import { internalDiagnostics, readiness } from "./services/health.js";
import { measureHttpRequest, operationsMetrics } from "./services/operations-metrics.js";
import {
  checkOrigin,
  clientOrigin,
  isMutation,
  sessionCookie,
} from "./utils/http-session.js";

export const app = express();
app.use(measureHttpRequest);
const maintenanceExceptions = new Set([
  "/media/session",
  "/reports",
  "/auth/login",
  "/auth/logout",
  "/auth/password/request",
  "/auth/password/reset",
  "/auth/email/request",
  "/auth/email/verify",
]);

app.set("trust proxy", config.isProduction
  ? (address: string, hop: number) => hop === 0 && address === config.bindHost
  : config.trustedProxy);
app.use("/api", (req, _res, next) => {
  if (config.isProduction && !proxyClientAddress(req)) {
    throw new ApiError(403, "INVALID_PROXY", "Production requests require the HTTPS reverse proxy");
  }
  checkOrigin(req, isMutation(req.method) && sessionCookie(req) !== undefined);
  next();
});
app.use(cors({ origin: clientOrigin, credentials: true }));
app.use("/api", rateLimit(1200, 60000), (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
app.get("/api/service-status", async (_req, res) =>
  res.json(await readServiceStatus()),
);
app.use("/api", async (req, _res, next) => {
  const path = req.path.toLowerCase().replace(/\/+$/, "");
  const receipts =
    req.method === "POST" && /^\/messages\/\d+\/(?:seen|delivered)$/.test(path);
  const disablePush =
    req.method === "DELETE" &&
    /^\/push\/subscriptions\/[a-f0-9-]{36}$/.test(path);
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    !receipts &&
    !disablePush &&
    !maintenanceExceptions.has(path) &&
    !/^\/admin(?:\/|$)/.test(path)
  ) {
    await assertWritableService();
  }
  next();
});
app.use("/api/media", mediaRouter);
app.use("/api/uploads", uploadRouter);
app.use("/api", express.json({ limit: "128kb", inflate: false }));

app.get("/health", internalDiagnostics, (_req, res) => {
  res.json({ status: "ok", app: "Chatty API" });
});
app.get("/ready", internalDiagnostics, async (_req, res) => {
  const report = await readiness();
  res.status(report.status === "ready" ? 200 : 503).json(report);
});
app.get("/metrics", internalDiagnostics, (_req, res) => {
  res.json({ uptimeSeconds: Math.floor(process.uptime()), memoryBytes: process.memoryUsage.rss(), ...operationsMetrics() });
});
app.use("/api/admin", adminRouter);
app.use("/api/push", pushRouter);

app.use("/api/auth", authRouter);
app.use("/api/users", userRouter);
app.use("/api/chats", chatRouter);
app.use("/api/calls", callRouter);
app.use("/api/ai", createAiRouter());
app.use("/api/messages", messageRouter);
app.use("/api/reports", reportRouter);
app.use("/api/contacts", contactRouter);
app.use("/api/communities", communityRouter);
app.use("/api/folders", folderRouter);
app.use("/api/stickers", stickerRouter);

app.use("/api", (_req, _res, next) =>
  next(new ApiError(404, "NOT_FOUND", "Route not found")),
);
app.use(errorHandler);
