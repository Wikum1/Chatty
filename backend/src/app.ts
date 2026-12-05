import cors from "cors";
import express from "express";
import { config } from "./config.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { authRouter } from "./routes/auth.routes.js";
import { chatRouter } from "./routes/chat.routes.js";
import { messageRouter } from "./routes/message.routes.js";
import { mediaRouter } from "./routes/media.routes.js";
import { uploadRouter } from "./routes/upload.routes.js";
import { userRouter } from "./routes/user.routes.js";

export const app = express();

app.use(cors({ origin: config.clientUrl, credentials: true }));
app.use("/api/media", mediaRouter);
app.use("/api/uploads", uploadRouter);
app.use(express.json({ limit: "70mb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", app: "Chatty API" });
});

app.use("/api/auth", authRouter);
app.use("/api/users", userRouter);
app.use("/api/chats", chatRouter);
app.use("/api/messages", messageRouter);

app.use(errorHandler);
