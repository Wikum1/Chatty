import dotenv from "dotenv";
import { prisma } from "../prisma.js";
import { pathId } from "../utils/request-input.js";

dotenv.config({ quiet: true });

async function run() {
  const [value, requested, approval, ...extra] = process.argv.slice(2);
  const userId = pathId.safeParse(value);
  if (!userId.success || (requested !== "ADMIN" && requested !== "MODERATOR" && requested !== "NONE") ||
    (approval !== undefined && approval !== "--apply") || extra.length) {
    throw Error("Usage: npm run admin:access -- USER_ID ADMIN|MODERATOR|NONE [--apply]");
  }
  const id = userId.data;
  const account = await prisma.user.findFirst({ where: { id, deletedAt: null, suspendedAt: null }, select: { id: true } });
  if (!account) throw Error("The account is unavailable.");
  if (approval !== "--apply") {
    console.log("Review role", requested, "for user", id, "and rerun with --apply to confirm.");
    return;
  }
  const role = requested === "NONE" ? null : requested;
  const changed = await prisma.$transaction(async (tx) => {
    const matches = await tx.$queryRaw<{ id: number }[]>`
      SELECT id FROM User WHERE id = ${id} AND deletedAt IS NULL AND suspendedAt IS NULL FOR UPDATE
    `;
    if (!matches.length) throw Error("The account is unavailable.");
    const current = await tx.adminAccess.findUnique({ where: { userId: id }, select: { role: true } });
    if ((current?.role ?? null) === role) return false;
    if (role) await tx.adminAccess.upsert({ where: { userId: id }, create: { userId: id, role }, update: { role } });
    else await tx.adminAccess.deleteMany({ where: { userId: id } });
    await tx.adminAudit.create({ data: { actorId: 0, action: "OPERATOR_ROLE_" + requested, target: String(id) } });
    return true;
  });
  console.log(changed ? "Updated administration access for user" : "Administration access already matches for user", id);
}

run().catch((cause) => {
  const message = cause instanceof Error && !cause.name.startsWith("Prisma") ? cause.message : "Administration access setup failed.";
  console.error(message);
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
