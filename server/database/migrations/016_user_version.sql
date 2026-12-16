-- Migration 016: version-based user profiles (SAD section 8.3, "User profile: version-based").
-- Every change of a user's profile, rights, status or password through account management raises `version` by one. A change
-- sent with the version the editor opened is refused (409) when someone else changed the user in between, instead of the
-- later save silently overwriting the earlier one. Sign-in bookkeeping (last login, re-hashing an old password) does not
-- count as a change. Safe to run again.

ALTER TABLE `users` ADD COLUMN IF NOT EXISTS `version` INT UNSIGNED NOT NULL DEFAULT 1
  COMMENT 'raised by every change through account management; a save with an older version is refused' AFTER `password_changed_at`;
