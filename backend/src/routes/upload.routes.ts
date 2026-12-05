import { json, Router, type ErrorRequestHandler } from "express";
import { uploadFile } from "../controllers/upload.controller.js";
import { requireAuth } from "../middleware/auth.js";

export const uploadRouter = Router();

uploadRouter.use(requireAuth);
uploadRouter.post("/", json({ limit: "70mb", inflate: false }), uploadFile);

const handleUploadParseError: ErrorRequestHandler = (error: { type?: string }, _req, res, next) => {
  switch (error.type) {
    case "entity.too.large":
      return res.status(413).json({ message: "File must be 50MB or smaller" });
    case "entity.parse.failed":
      return res.status(400).json({ message: "Invalid attachment upload" });
    case "encoding.unsupported":
    case "charset.unsupported":
      return res.status(415).json({ message: "Unsupported upload encoding" });
    default:
      next(error);
  }
};
uploadRouter.use(handleUploadParseError);
