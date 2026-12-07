import { Router } from "express";
import { blockUser, searchUsers, unblockUser, updateCover, updateProfile } from "../controllers/user.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";
import { accountPreferences, listBlockedUsers, listNotifications, readNotifications } from "../controllers/account.controller.js";
import { changeStoryPrivacy, createStory, deleteStory, listStories, recordStoryView, storyViewers } from "../controllers/story.controller.js";

export const userRouter = Router();

userRouter.use(requireAuth, rateLimit(90, 60000, (req) => String(req.user!.userId)));
userRouter.get("/search", searchUsers);
userRouter.patch("/profile", updateProfile);
userRouter.put("/cover", updateCover);
userRouter.get("/preferences", accountPreferences);
userRouter.patch("/preferences", accountPreferences);
userRouter.get("/notifications", listNotifications);
userRouter.patch("/notifications", readNotifications);
userRouter.get("/blocked", listBlockedUsers);
userRouter.get("/stories", listStories);
userRouter.post("/stories", createStory);
userRouter.post("/stories/:storyId/views", recordStoryView);
userRouter.get("/stories/:storyId/views", storyViewers);
userRouter.patch("/stories/:storyId", changeStoryPrivacy);
userRouter.delete("/stories/:storyId", deleteStory);
userRouter.post("/block/:userId", blockUser);
userRouter.delete("/block/:userId", unblockUser);
