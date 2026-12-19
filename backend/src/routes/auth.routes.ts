import { Router } from "express";
import { login, logout, me, register, revokeDevice, sessionCsrf, sessionList } from "../controllers/auth.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";
import { createRecoveryRouter } from "./recovery.routes.js";
import { accountSecurityRouter } from "./account-security.routes.js";

export const authRouter = Router();
authRouter.use(createRecoveryRouter());
authRouter.use("/security", accountSecurityRouter);

authRouter.post("/register", rateLimit(10, 15 * 60 * 1000), register);
authRouter.post("/login", rateLimit(40, 15 * 60 * 1000), login);
authRouter.post("/logout", requireAuth, logout);
authRouter.get("/me", requireAuth, me);
authRouter.get("/csrf", requireAuth, sessionCsrf);
authRouter.get("/sessions", requireAuth, rateLimit(30, 60000, (req) => String(req.user!.userId)), sessionList);
authRouter.delete("/sessions/:sessionId", requireAuth, rateLimit(30, 60000, (req) => String(req.user!.userId)), revokeDevice);
