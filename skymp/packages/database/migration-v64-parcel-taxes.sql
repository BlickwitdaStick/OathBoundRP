-- =============================================================================
-- Migration v64 - Weekly parcel taxes
-- Apply after migration-v63-stone-names.sql. Safe to run again.
-- parcels.weekly_tax: Septims the parcel's owner pays the hold each week, set
--   at the holdstone by the Jarl or Steward (0 = no tax).
-- parcels.tax_owed: unpaid tax carried over from earlier weeks.
-- parcels.tax_payer_id: the owner the tax is charged to; a new owner starts
--   clean and pays a week after taking the parcel.
-- parcels.tax_due_ms: when the next week's tax is taken (ms since epoch).
-- =============================================================================
USE `skymp_rp`;

ALTER TABLE `parcels`
  ADD COLUMN IF NOT EXISTS `weekly_tax`   INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `tax_owed`     INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `tax_payer_id` INT NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `tax_due_ms`   BIGINT NULL DEFAULT NULL;
