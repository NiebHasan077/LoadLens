CREATE TABLE `planner_states` (
	`scope` text PRIMARY KEY NOT NULL,
	`schema_version` integer NOT NULL,
	`payload` text NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
