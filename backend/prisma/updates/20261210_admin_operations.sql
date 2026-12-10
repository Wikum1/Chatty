-- AlterTable
ALTER TABLE `User` ADD COLUMN `suspendedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `AbuseReport` ADD COLUMN `reviewedAt` DATETIME(3) NULL,
    ADD COLUMN `status` ENUM('OPEN', 'REVIEWED', 'DISMISSED') NOT NULL DEFAULT 'OPEN';

-- CreateTable
CREATE TABLE `AdminAccess` (
    `userId` INTEGER NOT NULL,
    `role` ENUM('ADMIN', 'MODERATOR') NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdminAudit` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `actorId` INTEGER NOT NULL,
    `action` VARCHAR(32) NOT NULL,
    `target` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AdminAudit_actorId_createdAt_idx`(`actorId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `OperationalState` (
    `id` INTEGER NOT NULL,
    `maintenance` BOOLEAN NOT NULL DEFAULT false,
    `announcement` VARCHAR(500) NOT NULL DEFAULT '',
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `AbuseReport_status_createdAt_id_idx` ON `AbuseReport`(`status`, `createdAt`, `id`);

-- AddForeignKey
ALTER TABLE `AdminAccess` ADD CONSTRAINT `AdminAccess_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
