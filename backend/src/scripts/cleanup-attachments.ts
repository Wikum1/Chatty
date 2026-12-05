import "../config.js";
import { prisma } from "../prisma.js";
import { cleanupAttachments } from "../services/attachment-cleanup.js";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && !["--dry-run", "--apply"].includes(args[0]))) {
  console.error("Usage: npm run attachments:cleanup -- [--dry-run | --apply]");
  process.exitCode = 2;
} else {
  try {
    const result = await cleanupAttachments({ dryRun: args[0] !== "--apply" });
    console.log(JSON.stringify(result));
    if (result.retryable) process.exitCode = 1;
  } catch {
    console.error("Attachment cleanup could not complete");
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}
