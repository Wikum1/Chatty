import type { RequestHandler } from "express";
import { access, statfs } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { isMissingFile, maxAttachmentBytes, storageRoot } from "./attachment-storage.js";
import { workerMetrics } from "./operations-metrics.js";

export const internalDiagnostics: RequestHandler = (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") ||
    ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip"].some((header) => req.headers[header] !== undefined)) {
    res.sendStatus(404);
    return;
  }
  next();
};

async function storageHealth() {
  try {
    let root: string;
    try { root = await storageRoot(); }
    catch (error) {
      if (config.isProduction || !isMissingFile(error)) throw error;
      root = config.uploadDir;
      while (true) {
        try { await access(root, constants.W_OK); break; }
        catch (failure) {
          if (!isMissingFile(failure) || root === path.dirname(root)) throw failure;
          root = path.dirname(root);
        }
      }
    }
    await access(root, constants.W_OK);
    const space = await statfs(root, { bigint: true });
    const free = space.bavail * space.bsize;
    return { status: free >= BigInt(config.uploadLimits.minFreeBytes) + BigInt(maxAttachmentBytes) ? "ok" : "low_space", freeBytes: Number(free) };
  } catch { return { status: "unavailable", freeBytes: null }; }
}

async function probe() {
  const database = await prisma.$queryRaw`SELECT 1`.then(() => "ok", () => "unavailable");
  const storage = await storageHealth();
  const now = new Date();
  const jobs = database === "ok" ? await Promise.all([
    prisma.pushJob.count({ where: { state: "PENDING" } }),
    prisma.pushJob.count({ where: { state: "RUNNING", leaseUntil: { lte: now } } }),
    prisma.pushJob.count({ where: { state: "FAILED", finishedAt: { gte: new Date(now.getTime() - 3600000) } } })
  ]).then(([pending, expiredLeases, failedLastHour]) => ({ status: "ok", pending, expiredLeases, failedLastHour }),
    () => ({ status: "unavailable" })) : { status: "unavailable" };
  const workers = workerMetrics();
  const ready = database === "ok" && storage.status === "ok" && jobs.status === "ok" &&
    Object.values(workers).every((worker) => worker.status === "ok");
  return { status: ready ? "ready" : "not_ready", database, storage, jobs, workers };
}

let inFlight: ReturnType<typeof probe> | undefined;
let cached: { result: Awaited<ReturnType<typeof probe>>; until: number } | undefined;
export async function readiness() {
  if (cached && Date.now() < cached.until) return cached.result;
  inFlight ??= probe().then((result) => {
    cached = { result, until: Date.now() + 2000 };
    return result;
  }).finally(() => { inFlight = undefined; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([inFlight, new Promise<{ status: string; reason: string }>((resolve) => {
      timer = setTimeout(() => resolve({ status: "not_ready", reason: "probe_timeout" }), 2000);
      timer.unref();
    })]);
  } finally { clearTimeout(timer); }
}
