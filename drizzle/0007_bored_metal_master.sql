ALTER TABLE `planner_states` ADD `saved_by` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `planner_states` ADD `save_number` integer DEFAULT 0 NOT NULL;