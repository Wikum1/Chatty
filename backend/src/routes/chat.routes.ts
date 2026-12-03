import { Router } from "express";
import { addGroupMember, archiveChat, listChats, pinChat, removeGroupMember, startDirectChat, startGroupChat } from "../controllers/chat.controller.js";
import { requireAuth } from "../middleware/auth.js";

export const chatRouter = Router();

chatRouter.use(requireAuth);
chatRouter.get("/", listChats);
chatRouter.post("/direct", startDirectChat);
chatRouter.post("/group", startGroupChat);
chatRouter.patch("/:chatId/pin", pinChat);
chatRouter.patch("/:chatId/archive", archiveChat);
chatRouter.post("/:chatId/members", addGroupMember);
chatRouter.delete("/:chatId/members/:userId", removeGroupMember);
