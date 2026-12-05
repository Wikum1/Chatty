-- Add server-side revocation to an existing Chatty database.
CREATE TABLE IF NOT EXISTS `RevokedSession` (
  `tokenHash` CHAR(64) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  INDEX `RevokedSession_expiresAt_idx`(`expiresAt`),
  PRIMARY KEY (`tokenHash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
