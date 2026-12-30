CREATE TABLE `thread_repos` (
	`thread_id` text NOT NULL,
	`dir` text NOT NULL,
	`branch` text NOT NULL,
	`base_commit` text,
	`synced_commit` text,
	PRIMARY KEY(`thread_id`, `dir`),
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `thread_repos` (`thread_id`, `dir`, `branch`, `base_commit`, `synced_commit`) SELECT `id`, '', `branch`, `base_commit`, `synced_commit` FROM `threads` WHERE `project_id` IS NOT NULL AND `branch` IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `threads` DROP COLUMN `base_commit`;--> statement-breakpoint
ALTER TABLE `threads` DROP COLUMN `synced_commit`;