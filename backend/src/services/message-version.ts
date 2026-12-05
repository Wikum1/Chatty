import type { Prisma } from "@prisma/client";

// Every caller holds the chat's write lock, including changes to receipts and reactions.
export async function nextMessageVersion(tx: Prisma.TransactionClient, chatId: number) {
  const chat = await tx.chat.update({
    where: { id: chatId },
    data: { syncVersion: { increment: 1 } },
    select: { syncVersion: true }
  });
  return chat.syncVersion;
}
