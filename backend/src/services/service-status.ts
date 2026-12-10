import { prisma } from "../prisma.js";
import { ApiError } from "../utils/api-error.js";

type ServiceStatus = { maintenance: boolean; announcement: string; updatedAt: Date | null };
const inactive: ServiceStatus = { maintenance: false, announcement: "", updatedAt: null };
let cache: { value: ServiceStatus; expires: number } | undefined;
let pending: Promise<ServiceStatus> | undefined;
let revision = 0;

export function publishServiceStatus(value: ServiceStatus) {
  revision++;
  cache = { value, expires: Date.now() + 1500 };
}

export async function readServiceStatus() {
  if (cache && cache.expires > Date.now()) return cache.value;
  if (pending) return pending;
  const snapshot = revision;
  pending = prisma.operationalState.findUnique({
    where: { id: 1 }, select: { maintenance: true, announcement: true, updatedAt: true }
  }).then((row) => {
    const value = row ?? inactive;
    if (snapshot === revision) cache = { value, expires: Date.now() + 1500 };
    return cache?.value ?? value;
  }).finally(() => { pending = undefined; });
  return pending;
}

export async function assertWritableService() {
  if ((await readServiceStatus()).maintenance) {
    throw new ApiError(503, "SERVICE_MAINTENANCE", "Chatty is in maintenance mode. Please try again later.");
  }
}
