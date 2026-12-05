import { Router } from "express";
import { addGroupMember, archiveChat, listChats, pinChat, removeGroupMember, startDirectChat, startGroupChat } from "../controllers/chat.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";

export const chatRouter = Router();

chatRouter.use(requireAuth, rateLimit(180, 60000, (req) => String(req.user!.userId)));
chatRouter.get("/", listChats);
chatRouter.post("/direct", startDirectChat);
chatRouter.post("/group", startGroupChat);
chatRouter.patch("/:chatId/pin", pinChat);
chatRouter.patch("/:chatId/archive", archiveChat);
chatRouter.post("/:chatId/members", addGroupMember);
chatRouter.delete("/:chatId/members/:userId", removeGroupMember);
