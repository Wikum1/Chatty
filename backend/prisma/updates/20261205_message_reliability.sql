ALTER TABLE `Chat` ADD COLUMN `syncVersion` INTEGER NOT NULL DEFAULT 0;

ALTER TABLE `Message`
  ADD COLUMN `clientMessageId` CHAR(36) NULL,
  ADD COLUMN `requestFingerprint` CHAR(64) NULL,
  ADD COLUMN `syncVersion` INTEGER NOT NULL DEFAULT 0,
  ADD INDEX `Message_chatId_id_idx` (`chatId`, `id`),
  ADD INDEX `Message_chatId_syncVersion_id_idx` (`chatId`, `syncVersion`, `id`),
  ADD UNIQUE INDEX `Message_chatId_senderId_clientMessageId_key` (`chatId`, `senderId`, `clientMessageId`);
