import type { RequestHandler } from "express";

type AiTotals = { completed: number; rejected: number; failed: number; interrupted: number };
type ErrorEntry = { status: number; code: string; occurredAt: string };
const ai = new Map<string, AiTotals>();
const errors: ErrorEntry[] = [];
let hour = Math.floor(Date.now() / 3_600_000);
const aiPaths = new Set(["/assistant", "/assistant-voice", "/tools", "/summary", "/semantic-search", "/transcribe", "/files", "/sticker"]);

function rotate() {
  const next = Math.floor(Date.now() / 3_600_000);
  if (next !== hour) {
    hour = next;
    ai.clear();
  }
}

export const measureAiRequest: RequestHandler = (req, res, next) => {
  const operation = aiPaths.has(req.path) ? req.path.slice(1)
    : /^\/meetings\/\d+\/[a-f0-9-]{36}\/summary\/?$/i.test(req.path) ? "meeting-summary" : null;
  if (req.method === "POST" && operation) {
    res.once("close", () => {
      rotate();
      const stats = ai.get(operation) ?? { completed: 0, rejected: 0, failed: 0, interrupted: 0 };
      if (!res.writableFinished) stats.interrupted++;
      else if (res.statusCode >= 500 || res.locals.aiFailed) stats.failed++;
      else if (res.statusCode >= 400) stats.rejected++;
      else stats.completed++;
      ai.set(operation, stats);
    });
  }
  next();
};

export function noteOperationalError(status: number, code: string) {
  if (status < 500) return;
  errors.push({ status, code: /^[A-Z0-9_]{2,40}$/.test(code) ? code : "INTERNAL_ERROR", occurredAt: new Date().toISOString() });
  if (errors.length > 60) errors.shift();
}

export function operationsMetrics() {
  rotate();
  return { ai: Object.fromEntries(ai), aiWindow: new Date(hour * 3_600_000).toISOString(), errors: [...errors].reverse() };
}
