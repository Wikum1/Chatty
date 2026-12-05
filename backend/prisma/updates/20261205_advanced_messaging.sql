-- AlterTable
ALTER TABLE `User` ADD COLUMN `browserNotifications` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `notificationSounds` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `showLastSeen` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `showOnline` BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE `Chat` ADD COLUMN `expirationSeconds` INTEGER NULL;

-- AlterTable
ALTER TABLE `ChatMember` ADD COLUMN `bubbleTheme` VARCHAR(20) NULL,
    ADD COLUMN `wallpaperUrl` VARCHAR(2048) NULL;

-- AlterTable
ALTER TABLE `Message` ADD COLUMN `expiresAt` DATETIME(3) NULL,
    ADD COLUMN `forwarded` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `pinnedAt` DATETIME(3) NULL,
    ADD COLUMN `sharedAttachmentId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `MessageReceipt` ADD COLUMN `notificationReadAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `MessageStar` (
    `userId` INTEGER NOT NULL,
    `messageId` INTEGER NOT NULL,

    INDEX `MessageStar_messageId_idx`(`messageId`),
    PRIMARY KEY (`userId`, `messageId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ScheduledMessage` (
    `id` CHAR(36) NOT NULL,
    `chatId` INTEGER NOT NULL,
    `senderId` INTEGER NOT NULL,
    `content` TEXT NOT NULL,
    `sendAt` DATETIME(3) NOT NULL,
    `state` ENUM('PENDING', 'SENT', 'CANCELLED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `version` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ScheduledMessage_state_sendAt_id_idx`(`state`, `sendAt`, `id`),
    INDEX `ScheduledMessage_chatId_senderId_state_sendAt_idx`(`chatId`, `senderId`, `state`, `sendAt`),
    INDEX `ScheduledMessage_senderId_idx`(`senderId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Story` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `content` VARCHAR(400) NOT NULL,
    `private` BOOLEAN NOT NULL DEFAULT false,
    `isStatus` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,

    INDEX `Story_userId_expiresAt_idx`(`userId`, `expiresAt`),
    INDEX `Story_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ActiveSession` (
    `id` CHAR(36) NOT NULL,
    `userId` INTEGER NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `userAgent` VARCHAR(255) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ActiveSession_tokenHash_key`(`tokenHash`),
    INDEX `ActiveSession_userId_expiresAt_idx`(`userId`, `expiresAt`),
    INDEX `ActiveSession_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Message_sharedAttachmentId_idx` ON `Message`(`sharedAttachmentId`);

-- CreateIndex
CREATE INDEX `Message_chatId_pinnedAt_id_idx` ON `Message`(`chatId`, `pinnedAt`, `id`);

-- CreateIndex
CREATE INDEX `Message_expiresAt_deletedForEveryone_id_idx` ON `Message`(`expiresAt`, `deletedForEveryone`, `id`);

-- CreateIndex
CREATE INDEX `MessageReceipt_userId_notificationReadAt_id_idx` ON `MessageReceipt`(`userId`, `notificationReadAt`, `id`);

-- AddForeignKey
ALTER TABLE `Message` ADD CONSTRAINT `Message_sharedAttachmentId_fkey` FOREIGN KEY (`sharedAttachmentId`) REFERENCES `Attachment`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MessageStar` ADD CONSTRAINT `MessageStar_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MessageStar` ADD CONSTRAINT `MessageStar_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `Message`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScheduledMessage` ADD CONSTRAINT `ScheduledMessage_chatId_fkey` FOREIGN KEY (`chatId`) REFERENCES `Chat`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScheduledMessage` ADD CONSTRAINT `ScheduledMessage_senderId_fkey` FOREIGN KEY (`senderId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Story` ADD CONSTRAINT `Story_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ActiveSession` ADD CONSTRAINT `ActiveSession_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
