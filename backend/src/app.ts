import cors from "cors";
import express from "express";
import { config } from "./config.js";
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
import { ApiError } from "./utils/api-error.js";
import { rateLimit } from "./utils/rate-limit.js";

export const app = express();

if (process.env.TRUSTED_PROXY) app.set("trust proxy", process.env.TRUSTED_PROXY);
app.use(cors({ origin: config.clientUrl, credentials: true }));
app.use("/api", rateLimit(1200, 60000), (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
app.use("/api/media", mediaRouter);
app.use("/api/uploads", uploadRouter);
app.use("/api", express.json({ limit: "128kb", inflate: false }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", app: "Chatty API" });
});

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

app.use("/api", (_req, _res, next) => next(new ApiError(404, "NOT_FOUND", "Route not found")));
app.use(errorHandler);
