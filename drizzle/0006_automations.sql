CREATE TABLE `automation_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`automation_id` text,
	`due` text,
	`thread_id` text,
	`error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`automation_id`) REFERENCES `automations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `automation_runs_due` ON `automation_runs` (`automation_id`,`due`);--> statement-breakpoint
ALTER TABLE `automations` ADD `harness` text DEFAULT 'claude' NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `effort` text;--> statement-breakpoint
ALTER TABLE `automations` ADD `approvals` text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `files` text DEFAULT 'read_write' NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `network` text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE `automations` ADD `branch` text;