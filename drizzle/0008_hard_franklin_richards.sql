CREATE TABLE `canvas_links` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`link` text NOT NULL,
	`used_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
