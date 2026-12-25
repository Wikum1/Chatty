import { Prisma } from "@prisma/client";
import { logEvent } from "../utils/logger.js";

let reportedMissingTable = false;

export async function removePushSubscriptions(tx: Prisma.TransactionClient, userId: number, sessionHash?: string) {
  try {
    await tx.pushSubscription.deleteMany({ where: { userId, sessionHash } });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2021" ||
      error.meta?.modelName !== "PushSubscription") throw error;
    const table = error.meta?.table;
    if (typeof table !== "string" || !/(?:^|\.)PushSubscription$/i.test(table)) throw error;

    // An M17 database has no push rows to clean up. Keep the session change in the same transaction.
    if (!reportedMissingTable) {
      reportedMissingTable = true;
      logEvent("warn", "push_schema_missing");
    }
  }
}
