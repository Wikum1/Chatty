import { Router } from "express";
import { uploadFile } from "../controllers/upload.controller.js";
import { requireAuth } from "../middleware/auth.js";

export const uploadRouter = Router();

uploadRouter.use(requireAuth);
uploadRouter.post("/", uploadFile);
