-- Custom SQL migration file, put your code below! --
-- Generated empty by `drizzle-kit generate --custom`; this data step backfills the column 0024 added.
-- Existing Sessions inherit `turn_started_at` as their initial `last_user_message_at` so active conversations
-- appear in the recently chatted list immediately after upgrade; future user submissions advance it directly.
UPDATE `sessions`
SET `last_user_message_at` = `turn_started_at`
WHERE `last_user_message_at` IS NULL AND `turn_started_at` IS NOT NULL;
