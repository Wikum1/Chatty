-- CreateTable
CREATE TABLE `CallRecord` (
    `id` CHAR(36) NOT NULL,
    `chatId` INTEGER NOT NULL,
    `callerId` INTEGER NOT NULL,
    `calleeId` INTEGER NOT NULL,
    `mode` VARCHAR(8) NOT NULL,
    `outcome` VARCHAR(16) NOT NULL,
    `startedAt` DATETIME(3) NOT NULL,
    `connectedAt` DATETIME(3) NULL,
    `endedAt` DATETIME(3) NOT NULL,
    `missedSeenAt` DATETIME(3) NULL,

    INDEX `CallRecord_chatId_idx`(`chatId`),
    INDEX `CallRecord_callerId_endedAt_id_idx`(`callerId`, `endedAt`, `id`),
    INDEX `CallRecord_calleeId_endedAt_id_idx`(`calleeId`, `endedAt`, `id`),
    INDEX `CallRecord_calleeId_outcome_missedSeenAt_idx`(`calleeId`, `outcome`, `missedSeenAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `CallRecord` ADD CONSTRAINT `CallRecord_chatId_fkey` FOREIGN KEY (`chatId`) REFERENCES `Chat`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CallRecord` ADD CONSTRAINT `CallRecord_callerId_fkey` FOREIGN KEY (`callerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CallRecord` ADD CONSTRAINT `CallRecord_calleeId_fkey` FOREIGN KEY (`calleeId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
