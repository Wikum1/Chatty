import type { NextFunction, Request, Response } from "express";
import { asApiError } from "../utils/api-error.js";
import { noteOperationalError } from "../services/operations-metrics.js";

export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(error);
  const failure = asApiError(error);
  noteOperationalError(failure.status, failure.code);
  return res.status(failure.status).json({ code: failure.code, message: failure.message });
}
