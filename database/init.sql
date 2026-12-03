CREATE DATABASE IF NOT EXISTS chatty_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'chatty_user'@'localhost' IDENTIFIED BY 'chatty_password';
GRANT ALL PRIVILEGES ON chatty_db.* TO 'chatty_user'@'localhost';
FLUSH PRIVILEGES;
