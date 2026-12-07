-- AlterTable
ALTER TABLE `User` ADD COLUMN `coverAttachmentId` VARCHAR(191) NULL,
    ADD COLUMN `username` VARCHAR(24) NULL;

-- AlterTable
ALTER TABLE `Chat` ADD COLUMN `communityId` INTEGER NULL,
    ADD COLUMN `privateChannel` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `Story` ADD COLUMN `attachmentId` VARCHAR(191) NULL,
    ADD COLUMN `closeOnly` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `ContactLink` (
    `lowerUserId` INTEGER NOT NULL,
    `higherUserId` INTEGER NOT NULL,
    `requestedByLower` BOOLEAN NOT NULL,
    `closeForLower` BOOLEAN NOT NULL DEFAULT false,
    `closeForHigher` BOOLEAN NOT NULL DEFAULT false,
    `state` ENUM('PENDING', 'ACCEPTED', 'DECLINED') NOT NULL DEFAULT 'PENDING',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `ContactLink_higherUserId_state_updatedAt_idx`(`higherUserId`, `state`, `updatedAt`),
    PRIMARY KEY (`lowerUserId`, `higherUserId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Community` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `title` VARCHAR(100) NOT NULL,
    `description` VARCHAR(400) NOT NULL DEFAULT '',
    `public` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Community_public_id_idx`(`public`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommunityMember` (
    `communityId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `invitedById` INTEGER NULL,
    `role` ENUM('MEMBER', 'ADMIN') NOT NULL DEFAULT 'MEMBER',
    `joinedAt` DATETIME(3) NULL,
    `bannedAt` DATETIME(3) NULL,

    INDEX `CommunityMember_userId_joinedAt_idx`(`userId`, `joinedAt`),
    INDEX `CommunityMember_invitedById_userId_idx`(`invitedById`, `userId`),
    PRIMARY KEY (`communityId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `StoryView` (
    `storyId` INTEGER NOT NULL,
    `viewerId` INTEGER NOT NULL,
    `seenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reaction` VARCHAR(16) NULL,

    INDEX `StoryView_viewerId_idx`(`viewerId`),
    PRIMARY KEY (`storyId`, `viewerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `User_username_key` ON `User`(`username`);

-- CreateIndex
CREATE UNIQUE INDEX `User_coverAttachmentId_key` ON `User`(`coverAttachmentId`);

-- CreateIndex
CREATE INDEX `Chat_communityId_privateChannel_id_idx` ON `Chat`(`communityId`, `privateChannel`, `id`);

-- CreateIndex
CREATE UNIQUE INDEX `Story_attachmentId_key` ON `Story`(`attachmentId`);

-- AddForeignKey
ALTER TABLE `User` ADD CONSTRAINT `User_coverAttachmentId_fkey` FOREIGN KEY (`coverAttachmentId`) REFERENCES `Attachment`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ContactLink` ADD CONSTRAINT `ContactLink_lowerUserId_fkey` FOREIGN KEY (`lowerUserId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ContactLink` ADD CONSTRAINT `ContactLink_higherUserId_fkey` FOREIGN KEY (`higherUserId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Chat` ADD CONSTRAINT `Chat_communityId_fkey` FOREIGN KEY (`communityId`) REFERENCES `Community`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityMember` ADD CONSTRAINT `CommunityMember_communityId_fkey` FOREIGN KEY (`communityId`) REFERENCES `Community`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityMember` ADD CONSTRAINT `CommunityMember_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommunityMember` ADD CONSTRAINT `CommunityMember_invitedById_fkey` FOREIGN KEY (`invitedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Story` ADD CONSTRAINT `Story_attachmentId_fkey` FOREIGN KEY (`attachmentId`) REFERENCES `Attachment`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StoryView` ADD CONSTRAINT `StoryView_storyId_fkey` FOREIGN KEY (`storyId`) REFERENCES `Story`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StoryView` ADD CONSTRAINT `StoryView_viewerId_fkey` FOREIGN KEY (`viewerId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
