import { json, Router, type ErrorRequestHandler } from "express";
import { uploadFile } from "../controllers/upload.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { rateLimit } from "../utils/rate-limit.js";
import { ApiError } from "../utils/api-error.js";

export const uploadRouter = Router();

uploadRouter.use(requireAuth);
uploadRouter.post("/", rateLimit(30, 60000, (req) => String(req.user!.userId)), json({ limit: "70mb", inflate: false }), uploadFile);

const handleUploadParseError: ErrorRequestHandler = (error: { type?: string }, _req, res, next) => {
  switch (error.type) {
    case "entity.too.large":
      return next(new ApiError(413, "PAYLOAD_TOO_LARGE", "File must be 50MB or smaller"));
    case "entity.parse.failed":
      return next(new ApiError(400, "INVALID_INPUT", "Invalid attachment upload"));
    case "encoding.unsupported":
    case "charset.unsupported":
      return next(new ApiError(415, "UNSUPPORTED_ENCODING", "Unsupported upload encoding"));
    default:
      next(error);
  }
};
uploadRouter.use(handleUploadParseError);
