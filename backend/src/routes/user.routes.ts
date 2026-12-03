import { Router } from "express";
import { blockUser, searchUsers, unblockUser, updateProfile } from "../controllers/user.controller.js";
import { requireAuth } from "../middleware/auth.js";

export const userRouter = Router();

userRouter.use(requireAuth);
userRouter.get("/search", searchUsers);
userRouter.patch("/profile", updateProfile);
userRouter.post("/block/:userId", blockUser);
userRouter.delete("/block/:userId", unblockUser);
