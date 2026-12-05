import { Router } from "express";
import { blockUser, searchUsers, unblockUser, updateProfile } from "../controllers/user.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";

export const userRouter = Router();

userRouter.use(requireAuth, rateLimit(90, 60000, (req) => String(req.user!.userId)));
userRouter.get("/search", searchUsers);
userRouter.patch("/profile", updateProfile);
userRouter.post("/block/:userId", blockUser);
userRouter.delete("/block/:userId", unblockUser);
