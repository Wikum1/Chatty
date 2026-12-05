import { Router } from "express";
import { deleteEveryoneHttp, editMessageHttp, listMessages, markDeliveredHttp, markSeenHttp,
  reactToMessage, searchMessages, sendMessageHttp, syncMessages } from "../controllers/message.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";

export const messageRouter = Router();

messageRouter.use(requireAuth, rateLimit(180, 60000, (req) => String(req.user!.userId)));
messageRouter.get("/:chatId/search", searchMessages);
messageRouter.get("/:chatId/sync", syncMessages);
messageRouter.get("/:chatId", listMessages);
messageRouter.post("/", sendMessageHttp);
messageRouter.post("/:chatId/seen", markSeenHttp);
messageRouter.post("/:chatId/delivered", markDeliveredHttp);
messageRouter.put("/:messageId", editMessageHttp);
messageRouter.delete("/:messageId/everyone", deleteEveryoneHttp);
messageRouter.post("/:messageId/reactions", reactToMessage);
