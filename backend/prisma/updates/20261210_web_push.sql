-- CreateTable
CREATE TABLE `PushSubscription` (
    `id` CHAR(36) NOT NULL,
    `userId` INTEGER NOT NULL,
    `endpointHash` CHAR(64) NOT NULL,
    `endpoint` VARCHAR(2048) NOT NULL,
    `p256dh` VARCHAR(90) NOT NULL,
    `auth` VARCHAR(24) NOT NULL,
    `vapidKeyHash` CHAR(64) NOT NULL,
    `sessionHash` CHAR(64) NOT NULL,
    `sessionVersion` INTEGER NOT NULL,
    `sessionExpires` DATETIME(3) NOT NULL,
    `messages` BOOLEAN NOT NULL DEFAULT true,
    `calls` BOOLEAN NOT NULL DEFAULT true,
    `previews` BOOLEAN NOT NULL DEFAULT false,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PushSubscription_endpointHash_key`(`endpointHash`),
    INDEX `PushSubscription_userId_sessionExpires_idx`(`userId`, `sessionExpires`),
    INDEX `PushSubscription_sessionHash_idx`(`sessionHash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `PushSubscription` ADD CONSTRAINT `PushSubscription_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
