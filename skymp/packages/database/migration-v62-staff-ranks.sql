-- =============================================================================
-- Migration v62 - Staff ranks
-- Apply after migration-v61-server-flags.sql. Safe to run again.
-- Staff ranks, highest first: owner (Founder), councilor, senior (Senior
-- Staff), admin (Staff / Jarls), moderator, advisor. Councilor was a member
-- role in account_member_roles; it is a staff rank now, so those rows move to
-- staff_roles. An account that already has a staff role keeps it.
-- =============================================================================
USE `skymp_rp`;

INSERT INTO `staff_roles` (`account_id`, `role`, `notes`)
SELECT m.`account_id`, 'councilor', m.`notes`
FROM `account_member_roles` m
LEFT JOIN `staff_roles` s ON s.`account_id` = m.`account_id`
WHERE m.`role` = 'councilor' AND s.`account_id` IS NULL;

DELETE FROM `account_member_roles` WHERE `role` = 'councilor';

ALTER TABLE `staff_roles`
  MODIFY `role` VARCHAR(32) NOT NULL COMMENT 'owner, councilor, senior, admin (Staff / Jarls), moderator, advisor';
