CREATE TABLE `tool_uses` (
	`tool` text PRIMARY KEY NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`last_used` integer
);
