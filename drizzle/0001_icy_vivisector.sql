CREATE TABLE `ai_usage` (
	`owner_id` text NOT NULL,
	`day` text NOT NULL,
	`requests` integer NOT NULL,
	PRIMARY KEY(`owner_id`, `day`)
);
