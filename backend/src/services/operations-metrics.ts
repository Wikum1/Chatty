import type { RequestHandler } from "express";
import { logEvent } from "../utils/logger.js";

type AiTotals = { completed: number; rejected: number; failed: number; interrupted: number };
type ErrorEntry = { status: number; code: string; occurredAt: string };
const ai = new Map<string, AiTotals>();
const errors: ErrorEntry[] = [];
const http = { total: 0, inFlight: 0, completed: 0, rejected: 0, failed: 0, aborted: 0, durationMs: 0 };
const workers = {
  push: { lastSuccess: 0, failures: 0 },
  maintenance: { lastSuccess: 0, failures: 0 }
};

export function noteWorker(name: keyof typeof workers, success: boolean) {
  if (success) workers[name].lastSuccess = Date.now();
  else workers[name].failures++;
}

export function workerMetrics(now = Date.now()) {
  return Object.fromEntries(Object.entries(workers).map(([name, value]) => [
    name, { status: !value.lastSuccess ? "starting" : now - value.lastSuccess > 30_000 ? "stalled" : "ok",
      ageSeconds: value.lastSuccess ? Math.floor((now - value.lastSuccess) / 1000) : null, failures: value.failures }
  ]));
}

export const measureHttpRequest: RequestHandler = (req, res, next) => {
  const started = performance.now();
  http.total++;
  http.inFlight++;
  res.once("close", () => {
    const durationMs = Math.round(performance.now() - started);
    http.inFlight--;
    http.durationMs += durationMs;
    if (!res.writableFinished) http.aborted++;
    else if (res.statusCode >= 500) http.failed++;
    else if (res.statusCode >= 400) http.rejected++;
    else http.completed++;
    if (!res.writableFinished || res.statusCode >= 500 || durationMs > 2000) {
      logEvent("warn", "http_failure", { method: req.method, status: res.writableFinished ? res.statusCode : 499, durationMs });
    }
  });
  next();
};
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
  return { ai: Object.fromEntries(ai), aiWindow: new Date(hour * 3_600_000).toISOString(), errors: [...errors].reverse(), http: { ...http }, workers: workerMetrics() };
}
