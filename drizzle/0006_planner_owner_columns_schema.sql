PRAGMA foreign_keys=OFF;--> statement-breakpoint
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
INSERT INTO `__new_planner_states`("owner_id", "scope", "schema_version", "payload", "updated_at", "opened_at") SELECT "owner_id", "scope", "schema_version", "payload", "updated_at", "opened_at" FROM `planner_states`;--> statement-breakpoint
DROP TABLE `planner_states`;--> statement-breakpoint
ALTER TABLE `__new_planner_states` RENAME TO `planner_states`;--> statement-breakpoint
PRAGMA foreign_keys=ON;