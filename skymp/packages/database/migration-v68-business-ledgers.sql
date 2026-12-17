-- =============================================================================
-- Migration v68 - Business ledgers (payroll)
-- Apply after migration-v67-scenes-keybinds.sql. Safe to run again.
-- business_books: the books kept at one business ledger in the world. Either a
--   shop's (a parcel, run by its owner) or a hold's (an organization, run by
--   its leaders: guards and the like). Wages come out of the strongbox, a
--   container in that parcel or in one of the organization's parcels.
-- business_employees: who is hired at those books and their hourly wage.
--   owed: wages the strongbox could not cover yet; paid when gold is back.
--   Fired employees keep their row (active = 0) so their record stays.
-- business_shifts: every shift worked. ended_at NULL = on shift now.
--   paid_through: the shift is paid up to this time. last_seen_at: the last
--   time the server saw the shift running (a restart ends it there).
-- No foreign keys: the record stays after a character or parcel is deleted.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `business_books` (
  `id`             INT AUTO_INCREMENT PRIMARY KEY,
  `ledger_desc`    VARCHAR(64) NOT NULL COMMENT 'FormDesc of the ledger reference',
  `kind`           ENUM('parcel', 'org') NOT NULL,
  `parcel_id`      INT DEFAULT NULL,
  `org_id`         VARCHAR(64) DEFAULT NULL,
  `strongbox_desc` VARCHAR(64) DEFAULT NULL COMMENT 'FormDesc of the container wages come from',
  `opened_by`      INT DEFAULT NULL COMMENT 'Character who opened the books',
  `created_at`     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `closed`         TINYINT(1) NOT NULL DEFAULT 0,
  KEY `idx_books_ledger` (`ledger_desc`, `closed`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `business_employees` (
  `id`            INT AUTO_INCREMENT PRIMARY KEY,
  `book_id`       INT NOT NULL,
  `character_id`  INT NOT NULL,
  `wage_per_hour` INT NOT NULL DEFAULT 0,
  `owed`          INT NOT NULL DEFAULT 0,
  `total_seconds` BIGINT NOT NULL DEFAULT 0,
  `total_paid`    INT NOT NULL DEFAULT 0,
  `hired_by`      INT DEFAULT NULL,
  `hired_at`      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  `active`        TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY `uq_employee_book` (`book_id`, `character_id`),
  KEY `idx_employee_character` (`character_id`, `active`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `business_shifts` (
  `id`           INT AUTO_INCREMENT PRIMARY KEY,
  `book_id`      INT NOT NULL,
  `character_id` INT NOT NULL,
  `started_at`   DATETIME NOT NULL,
  `paid_through` DATETIME NOT NULL,
  `last_seen_at` DATETIME NOT NULL,
  `ended_at`     DATETIME DEFAULT NULL,
  `seconds`      INT NOT NULL DEFAULT 0,
  `paid`         INT NOT NULL DEFAULT 0,
  `owed`         INT NOT NULL DEFAULT 0,
  `end_reason`   VARCHAR(32) DEFAULT NULL,
  KEY `idx_shifts_open` (`ended_at`),
  KEY `idx_shifts_book` (`book_id`, `started_at`),
  KEY `idx_shifts_character` (`character_id`, `started_at`)
) ENGINE=InnoDB;
