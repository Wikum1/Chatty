import { Router } from "express";
import { addGroupMember, archiveChat, listChats, pinChat, removeGroupMember, startDirectChat, startGroupChat,
  updateGroupRoleHttp, updateGroupRulesHttp } from "../controllers/chat.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";
import { chatPreferencesHttp, expirationHttp, listConversationContentHttp } from "../controllers/advanced-messages.controller.js";
import { cancelScheduleHttp, editScheduleHttp, listScheduledHttp, scheduleHttp } from "../controllers/scheduled-messages.controller.js";

export const chatRouter = Router();

chatRouter.use(requireAuth, rateLimit(180, 60000, (req) => String(req.user!.userId)));
chatRouter.get("/", listChats);
chatRouter.post("/direct", startDirectChat);
chatRouter.post("/group", startGroupChat);
chatRouter.patch("/:chatId/pin", pinChat);
chatRouter.patch("/:chatId/archive", archiveChat);
chatRouter.get("/:chatId/content/:kind", listConversationContentHttp);
chatRouter.get("/:chatId/preferences", chatPreferencesHttp);
chatRouter.patch("/:chatId/preferences", chatPreferencesHttp);
chatRouter.patch("/:chatId/expiration", expirationHttp);
chatRouter.get("/:chatId/scheduled", listScheduledHttp);
chatRouter.post("/:chatId/scheduled", scheduleHttp);
chatRouter.patch("/:chatId/scheduled/:id", editScheduleHttp);
chatRouter.delete("/:chatId/scheduled/:id", cancelScheduleHttp);
chatRouter.post("/:chatId/members", addGroupMember);
chatRouter.patch("/:chatId/group-permissions", updateGroupRulesHttp);
chatRouter.patch("/:chatId/members/:userId/role", updateGroupRoleHttp);
chatRouter.delete("/:chatId/members/:userId", removeGroupMember);
