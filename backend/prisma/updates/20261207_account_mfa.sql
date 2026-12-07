ALTER TABLE `User` ADD COLUMN `mfaSecret` VARCHAR(128) NULL,
    ADD COLUMN `mfaPendingSecret` VARCHAR(128) NULL,
    ADD COLUMN `mfaPendingUntil` DATETIME(3) NULL,
    ADD COLUMN `mfaLastStep` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `securityAlerts` BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE `MfaRecoveryCode` (
    `userId` INTEGER NOT NULL,
    `hash` CHAR(64) NOT NULL,
    PRIMARY KEY (`userId`, `hash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `LoginEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `userAgent` VARCHAR(255) NOT NULL,
    `newBrowser` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX `LoginEvent_userId_createdAt_id_idx`(`userId`, `createdAt`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `MfaRecoveryCode` ADD CONSTRAINT `MfaRecoveryCode_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `LoginEvent` ADD CONSTRAINT `LoginEvent_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
