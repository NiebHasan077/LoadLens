-- Custom SQL migration file, put your code below! --
-- Hand-written, from `pnpm db:generate --custom` (T10). Saved plans move from
-- one key column, "<owner id>:<planner>", to separate owner_id and scope
-- columns, plus opened_at for the cleanup of unused plans. drizzle-kit's own
-- SQL for this change copies owner_id and opened_at from the old table, which
-- has neither. SQLite in the tests refuses that, but D1 reads an unknown
-- double-quoted name as text, so every row would have got the words
-- 'owner_id' and 'opened_at'. Migration 0006, which drizzle-kit generated
-- next, copies the finished table once more and records it in drizzle/meta;
-- tests/migrations.test.ts checks the result against that record. Never
-- record this migration as applied by hand: 0006 would then copy the old
-- table in the same wrong way, without an error on D1.
CREATE TABLE `__new_planner_states` (
	`owner_id` text NOT NULL,
	`scope` text NOT NULL,
	`schema_version` integer NOT NULL,
	`payload` text NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`opened_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	PRIMARY KEY(`owner_id`, `scope`)
);
--> statement-breakpoint
-- The owner id is the part before the first colon, as owner ids hold none
-- (lib/server/owner.ts). A key with no owner part keeps an empty owner_id,
-- which no browser has, and the cleanup removes it after a year. opened_at
-- starts at the time of this migration.
INSERT INTO `__new_planner_states` (`owner_id`, `scope`, `schema_version`, `payload`, `updated_at`)
SELECT
	CASE WHEN instr(`scope`, ':') > 1 THEN substr(`scope`, 1, instr(`scope`, ':') - 1) ELSE '' END,
	CASE WHEN instr(`scope`, ':') > 1 THEN substr(`scope`, instr(`scope`, ':') + 1) ELSE `scope` END,
	`schema_version`,
	`payload`,
	`updated_at`
FROM `planner_states`;
--> statement-breakpoint
DROP TABLE `planner_states`;
--> statement-breakpoint
ALTER TABLE `__new_planner_states` RENAME TO `planner_states`;
