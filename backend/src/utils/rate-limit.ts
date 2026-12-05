import type { Request, RequestHandler } from "express";

type Bucket = { count: number; reset: number };

export function requestBudget(limit: number, windowMs: number, capacity = 20000) {
  const buckets = new Map<string, Bucket>();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) if (bucket.reset <= now) buckets.delete(key);
  }, windowMs);
  sweep.unref();

  return (key: string, now = Date.now()) => {
    let bucket = buckets.get(key);
    if (!bucket || bucket.reset <= now) {
      if (!bucket && buckets.size >= capacity) return { remaining: 0, retryAfter: Math.ceil(windowMs / 1000) };
      bucket = { count: 0, reset: now + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= limit) {
      return { remaining: 0, retryAfter: Math.max(1, Math.ceil((bucket.reset - now) / 1000)) };
    }
    bucket.count++;
    return { remaining: limit - bucket.count, retryAfter: 0 };
  };
}

export function rateLimit(limit: number, windowMs: number, key: (req: Request) => string = (req) => req.ip || "unknown"): RequestHandler {
  const consume = requestBudget(limit, windowMs);
  return (req, res, next) => {
    if (req.method === "OPTIONS") return next();
    const result = consume(key(req));
    res.set("RateLimit-Limit", String(limit));
    res.set("RateLimit-Remaining", String(result.remaining));
    if (!result.retryAfter) return next();
    res.set("Retry-After", String(result.retryAfter));
    return res.status(429).json({ code: "RATE_LIMITED", message: "Too many requests. Please try again later" });
  };
}
