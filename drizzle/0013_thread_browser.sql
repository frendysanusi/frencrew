ALTER TABLE `automations` ADD `browser` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `threads` ADD `browser` text DEFAULT 'local' NOT NULL;