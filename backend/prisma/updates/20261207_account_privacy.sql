ALTER TABLE `User` ADD COLUMN `discoverable` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `deletedAt` DATETIME(3) NULL;

CREATE TABLE `AbuseReport` (
    `id` CHAR(36) NOT NULL,
    `reporterId` INTEGER NOT NULL,
    `targetUserId` INTEGER NOT NULL,
    `messageId` INTEGER NULL,
    `chatId` INTEGER NOT NULL,
    `reason` VARCHAR(20) NOT NULL,
    `note` VARCHAR(500) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `AbuseReport_reporterId_createdAt_idx`(`reporterId`, `createdAt`),
    INDEX `AbuseReport_targetUserId_createdAt_idx`(`targetUserId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `AbuseReport` ADD CONSTRAINT `AbuseReport_reporterId_fkey` FOREIGN KEY (`reporterId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AbuseReport` ADD CONSTRAINT `AbuseReport_targetUserId_fkey` FOREIGN KEY (`targetUserId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
