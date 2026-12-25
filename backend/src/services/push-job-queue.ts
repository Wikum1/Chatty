import { randomUUID } from "node:crypto";
import type { Prisma, PushJob } from "@prisma/client";
import { prisma } from "../prisma.js";
import { noteWorker } from "./operations-metrics.js";
import { logEvent } from "../utils/logger.js";

export const maxPushAttempts = 3;
export const pushLeaseMs = 30_000;
const retentionMs = 24 * 60 * 60 * 1000;
const cleanupBatch = 500;

export type ClaimedPushJob = PushJob & { leaseToken: string; leaseUntil: Date };
type FailureCode = "EXPIRED" | "LEASE_EXHAUSTED" | "PROCESSING_FAILED" | "RELAY_FAILED" |
  "RETRY_EXHAUSTED" | "SUBSCRIPTION_GONE" | "PUSH_DISABLED" | "INELIGIBLE";
export type PushJobResult =
  | { state: "PENDING"; availableAt: Date }
  | { state: "SUCCEEDED" | "SKIPPED" | "FAILED"; failureCode?: FailureCode };

function available(now: Date): Prisma.PushJobWhereInput {
  return {
    attempts: { lt: maxPushAttempts },
    expiresAt: { gt: now },
    OR: [
      { state: "PENDING", availableAt: { lte: now } },
      { state: "RUNNING", leaseUntil: { lte: now } }
    ]
  };
}

function owned(job: ClaimedPushJob, now: Date): Prisma.PushJobWhereInput {
  return { id: job.id, state: "RUNNING", leaseToken: job.leaseToken, leaseUntil: { gt: now } };
}

export async function claimPushJobs(limit: number, now = new Date()): Promise<ClaimedPushJob[]> {
  if (limit <= 0) return [];
  const candidates = await prisma.pushJob.findMany({
    where: available(now), orderBy: [{ availableAt: "asc" }, { id: "asc" }],
    select: { id: true }, take: limit * 2
  });
  const jobs: ClaimedPushJob[] = [];
  for (const { id } of candidates) {
    const leaseToken = randomUUID();
    const leaseUntil = new Date(now.getTime() + pushLeaseMs);
    // The conditional write is the claim. Concurrent selectors cannot both
    // claim the same row, including a previously expired lease.
    const changed = await prisma.pushJob.updateMany({
      where: { id, ...available(now) },
      data: { state: "RUNNING", leaseToken, leaseUntil, attempts: { increment: 1 } }
    });
    if (changed.count) {
      const job = await prisma.pushJob.findFirst({ where: { id, leaseToken, state: "RUNNING" } });
      if (job?.leaseToken && job.leaseUntil) jobs.push({ ...job, leaseToken: job.leaseToken, leaseUntil: job.leaseUntil });
    }
    if (jobs.length === limit) break;
  }
  return jobs;
}

export async function renewPushLease(job: ClaimedPushJob, now = new Date()) {
  const renewed = await prisma.pushJob.updateMany({
    where: { ...owned(job, now), expiresAt: { gt: new Date(now.getTime() + 1000) } },
    data: { leaseUntil: new Date(now.getTime() + pushLeaseMs) }
  });
  return renewed.count === 1;
}

export function retryPushJob(job: ClaimedPushJob, minimumDelay = 0, deadline = job.expiresAt,
  failureCode: FailureCode = "RETRY_EXHAUSTED", now = new Date()): PushJobResult {
  if (job.attempts >= maxPushAttempts) return { state: "FAILED", failureCode };
  const backoff = Math.min(4000, 500 * 2 ** Math.max(0, job.attempts - 1)) + Math.floor(Math.random() * 125);
  const at = now.getTime() + Math.max(backoff, minimumDelay);
  if (at + 1000 > Math.min(deadline.getTime(), job.expiresAt.getTime())) {
    return { state: "FAILED", failureCode: "EXPIRED" };
  }
  return { state: "PENDING", availableAt: new Date(at) };
}

export async function settlePushJob(job: ClaimedPushJob, result: PushJobResult, now = new Date()) {
  const data: Prisma.PushJobUpdateManyMutationInput = result.state === "PENDING" ?
    { state: result.state, availableAt: result.availableAt, leaseToken: null, leaseUntil: null } :
    { state: result.state, failureCode: result.failureCode ?? null, finishedAt: now, leaseToken: null, leaseUntil: null };
  const settled = await prisma.pushJob.updateMany({ where: owned(job, now), data });
  return settled.count === 1;
}

export async function advancePushFanout(job: ClaimedPushJob, deliveries: Prisma.PushJobCreateManyInput[],
  nextCursor?: string, now = new Date()) {
  // Persist the page and cursor together. A stale worker cannot enqueue a page
  // after its lease has been reclaimed, and retrying cannot duplicate deliveries.
  return prisma.$transaction(async (tx) => {
    const changed = await tx.pushJob.updateMany({
      where: owned(job, now),
      data: nextCursor === undefined
        ? { state: "SUCCEEDED", finishedAt: now, leaseToken: null, leaseUntil: null }
        : { state: "PENDING", cursor: nextCursor, attempts: 0, availableAt: now, leaseToken: null, leaseUntil: null }
    });
    if (!changed.count) return false;
    if (deliveries.length) await tx.pushJob.createMany({ data: deliveries, skipDuplicates: true });
    return true;
  });
}

export async function cleanupPushJobs(now = new Date()) {
  const unleased: Prisma.PushJobWhereInput = {
    OR: [{ state: "PENDING" }, { state: "RUNNING", leaseUntil: { lte: now } }]
  };
  await prisma.pushJob.updateMany({
    where: { ...unleased, expiresAt: { lte: now } },
    data: { state: "SKIPPED", failureCode: "EXPIRED", finishedAt: now, leaseToken: null, leaseUntil: null },
    limit: cleanupBatch
  });
  await prisma.pushJob.updateMany({
    where: { ...unleased, attempts: { gte: maxPushAttempts } },
    data: { state: "FAILED", failureCode: "LEASE_EXHAUSTED", finishedAt: now, leaseToken: null, leaseUntil: null },
    limit: cleanupBatch
  });
  await prisma.pushJob.deleteMany({
    where: { finishedAt: { lte: new Date(now.getTime() - retentionMs) } },
    limit: cleanupBatch
  });
}

export type PushJobProcessor = (job: ClaimedPushJob) => Promise<PushJobResult | undefined>;

export async function runPushJob(job: ClaimedPushJob, process: PushJobProcessor) {
  let result: PushJobResult | undefined;
  try { result = await process(job); }
  catch { result = retryPushJob(job, 0, job.expiresAt, "PROCESSING_FAILED"); }
  // Fanout handlers advance their cursor and insert child jobs atomically.
  if (result) await settlePushJob(job, result);
}

export function startPushJobWorker(process: PushJobProcessor, { concurrency = 6, pollMs = 250 } = {}) {
  const active = new Set<Promise<void>>();
  let polling: Promise<void> | undefined;
  let nextCleanup = 0;
  let nextPoll = 0;
  let unavailable = false;
  let stopping = false;

  function tick() {
    if (stopping || polling || Date.now() < nextPoll) return;
    polling = (async () => {
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 5000;
        await cleanupPushJobs();
      }
      if (stopping || active.size >= concurrency) return;
      const jobs = await claimPushJobs(concurrency - active.size);
      for (const job of jobs) {
        const work = runPushJob(job, process).catch(() => {
          logEvent("warn", "push_settlement_retry");
        }).finally(() => active.delete(work));
        active.add(work);
      }
    })().then(() => { unavailable = false; noteWorker("push", true); }).catch(() => {
      nextPoll = Date.now() + 3000;
      noteWorker("push", false);
      if (!unavailable) logEvent("warn", "push_worker_retry");
      unavailable = true;
    })
      .finally(() => { polling = undefined; });
  }
  const timer = setInterval(tick, pollMs);
  timer.unref();
  tick();

  return async () => {
    stopping = true;
    clearInterval(timer);
    await polling;
    await Promise.all(active);
  };
}
