import { Router } from "express";
import { deleteEveryoneHttp, editMessageHttp, listMessages, listRevisionsHttp, markDeliveredHttp, markSeenHttp,
  reactToMessage, searchMessages, sendMessageHttp, syncMessages } from "../controllers/message.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";
import { bulkDeleteHttp, forwardHttp, listStarsHttp, pinMessageHttp, starIdsHttp, starsHttp } from "../controllers/advanced-messages.controller.js";

export const messageRouter = Router();

messageRouter.use(requireAuth, rateLimit(180, 60000, (req) => String(req.user!.userId)));
messageRouter.get("/starred", listStarsHttp);
messageRouter.get("/:chatId/search", searchMessages);
messageRouter.get("/:chatId/sync", syncMessages);
messageRouter.get("/:messageId/revisions", listRevisionsHttp);
messageRouter.get("/:chatId", listMessages);
messageRouter.post("/", sendMessageHttp);
messageRouter.post("/:chatId/seen", markSeenHttp);
messageRouter.post("/:chatId/delivered", markDeliveredHttp);
messageRouter.post("/:chatId/forward", forwardHttp);
messageRouter.post("/:chatId/stars/lookup", starIdsHttp);
messageRouter.put("/:chatId/stars", starsHttp);
messageRouter.put("/:chatId/pins/:messageId", pinMessageHttp);
messageRouter.post("/:chatId/delete-selection", bulkDeleteHttp);
messageRouter.put("/:messageId", editMessageHttp);
messageRouter.delete("/:messageId/everyone", deleteEveryoneHttp);
messageRouter.post("/:messageId/reactions", reactToMessage);
