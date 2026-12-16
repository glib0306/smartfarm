-- Migration 017: the time of a password change to the millisecond.
-- A sign-in token carries the time it was issued (ms); a token issued before the user's last password change is refused
-- (core/auth.js userFromToken). Stored to the second, a token issued earlier in the same second as the change still passed.
-- Safe to run again.

ALTER TABLE `users` MODIFY `password_changed_at` DATETIME(3) NULL;
