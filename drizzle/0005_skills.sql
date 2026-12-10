CREATE TABLE `skill_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`scope` text DEFAULT 'all' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skill_folders_path_unique` ON `skill_folders` (`path`);--> statement-breakpoint
CREATE TABLE `skill_projects` (
	`folder_id` text NOT NULL,
	`name` text NOT NULL,
	`project_id` text NOT NULL,
	PRIMARY KEY(`folder_id`, `name`, `project_id`),
	FOREIGN KEY (`folder_id`) REFERENCES `skill_folders`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `skills` (
	`folder_id` text NOT NULL,
	`name` text NOT NULL,
	`scope` text NOT NULL,
	PRIMARY KEY(`folder_id`, `name`),
	FOREIGN KEY (`folder_id`) REFERENCES `skill_folders`(`id`) ON UPDATE no action ON DELETE cascade
);
