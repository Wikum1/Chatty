-- AlterTable
ALTER TABLE `User` ADD COLUMN `saveEditHistory` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `Chat` ADD COLUMN `membersCanInvite` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `membersCanPin` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `membersCanSend` BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE `ScheduledMessage` ADD COLUMN `attachmentId` VARCHAR(191) NULL,
    ADD COLUMN `requestHash` CHAR(64) NULL,
    ADD COLUMN `type` ENUM('TEXT', 'IMAGE', 'AUDIO', 'FILE', 'SYSTEM') NOT NULL DEFAULT 'TEXT';

-- CreateTable
CREATE TABLE `ChatFolder` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `name` VARCHAR(36) NOT NULL,

    UNIQUE INDEX `ChatFolder_id_userId_key`(`id`, `userId`),
    UNIQUE INDEX `ChatFolder_userId_name_key`(`userId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ChatFolderEntry` (
    `folderId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `chatId` INTEGER NOT NULL,

    INDEX `ChatFolderEntry_folderId_userId_idx`(`folderId`, `userId`),
    INDEX `ChatFolderEntry_chatId_userId_idx`(`chatId`, `userId`),
    PRIMARY KEY (`folderId`, `chatId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MessageRevision` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `messageId` INTEGER NOT NULL,
    `senderId` INTEGER NOT NULL,
    `content` TEXT NOT NULL,
    `replacedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `MessageRevision_messageId_id_idx`(`messageId`, `id`),
    INDEX `MessageRevision_senderId_idx`(`senderId`),
    INDEX `MessageRevision_replacedAt_idx`(`replacedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MessageMention` (
    `messageId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `username` VARCHAR(24) NOT NULL,

    INDEX `MessageMention_userId_idx`(`userId`),
    PRIMARY KEY (`messageId`, `username`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StickerPack` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `name` VARCHAR(36) NOT NULL,

    UNIQUE INDEX `StickerPack_userId_name_key`(`userId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StickerAsset` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `packId` INTEGER NOT NULL,
    `attachmentId` VARCHAR(191) NOT NULL,
    `label` VARCHAR(80) NOT NULL,

    UNIQUE INDEX `StickerAsset_attachmentId_key`(`attachmentId`),
    INDEX `StickerAsset_packId_id_idx`(`packId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `ScheduledMessage_attachmentId_key` ON `ScheduledMessage`(`attachmentId`);

-- AddForeignKey
ALTER TABLE `ChatFolder` ADD CONSTRAINT `ChatFolder_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ChatFolderEntry` ADD CONSTRAINT `ChatFolderEntry_folderId_userId_fkey` FOREIGN KEY (`folderId`, `userId`) REFERENCES `ChatFolder`(`id`, `userId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ChatFolderEntry` ADD CONSTRAINT `ChatFolderEntry_chatId_userId_fkey` FOREIGN KEY (`chatId`, `userId`) REFERENCES `ChatMember`(`chatId`, `userId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MessageRevision` ADD CONSTRAINT `MessageRevision_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `Message`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MessageRevision` ADD CONSTRAINT `MessageRevision_senderId_fkey` FOREIGN KEY (`senderId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MessageMention` ADD CONSTRAINT `MessageMention_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `Message`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MessageMention` ADD CONSTRAINT `MessageMention_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ScheduledMessage` ADD CONSTRAINT `ScheduledMessage_attachmentId_fkey` FOREIGN KEY (`attachmentId`) REFERENCES `Attachment`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StickerPack` ADD CONSTRAINT `StickerPack_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StickerAsset` ADD CONSTRAINT `StickerAsset_packId_fkey` FOREIGN KEY (`packId`) REFERENCES `StickerPack`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StickerAsset` ADD CONSTRAINT `StickerAsset_attachmentId_fkey` FOREIGN KEY (`attachmentId`) REFERENCES `Attachment`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
