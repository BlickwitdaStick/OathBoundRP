-- =============================================================================
-- Migration v66 - Trade log
-- Apply after migration-v65-whiterun-start.sql. Safe to run again.
-- trade_log: one row per finished trade between two players (trade menu).
--   items_a / items_b: JSON list of what each side gave ({baseId, count, name}).
--   gold_a / gold_b: gold each side gave. transfer_id matches the rows the
--   trade wrote in gold_transactions and inventory_transactions.
--   No foreign keys: the record stays after a character is deleted.
-- =============================================================================
USE `skymp_rp`;

CREATE TABLE IF NOT EXISTS `trade_log` (
  `id`          INT AUTO_INCREMENT PRIMARY KEY,
  `transfer_id` CHAR(36) NOT NULL,
  `char_a_id`   INT NOT NULL COMMENT 'Character who offered the trade',
  `char_b_id`   INT NOT NULL COMMENT 'Character who accepted it',
  `items_a`     TEXT NOT NULL COMMENT 'JSON: items A gave',
  `items_b`     TEXT NOT NULL COMMENT 'JSON: items B gave',
  `gold_a`      INT NOT NULL DEFAULT 0,
  `gold_b`      INT NOT NULL DEFAULT 0,
  `location`    VARCHAR(128) DEFAULT NULL,
  `created_at`  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY `idx_trade_char_a` (`char_a_id`, `created_at`),
  KEY `idx_trade_char_b` (`char_b_id`, `created_at`),
  KEY `idx_trade_transfer` (`transfer_id`)
) ENGINE=InnoDB;
