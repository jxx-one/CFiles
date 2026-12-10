CREATE TABLE `download_records` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`path` text NOT NULL,
	`name` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`ip` text DEFAULT '' NOT NULL,
	`source` text DEFAULT 'web' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `download_records_at_idx` ON `download_records` (`at`);--> statement-breakpoint
CREATE INDEX `download_records_path_idx` ON `download_records` (`path`);--> statement-breakpoint
CREATE TABLE `login_records` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`ip` text DEFAULT '' NOT NULL,
	`device` text DEFAULT '' NOT NULL,
	`user_agent` text,
	`username` text,
	`success` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `login_records_at_idx` ON `login_records` (`at`);--> statement-breakpoint
CREATE INDEX `login_records_success_idx` ON `login_records` (`success`);--> statement-breakpoint
CREATE TABLE `shares` (
	`id` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`expires_at` integer,
	`active` integer DEFAULT 1 NOT NULL,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	`last_access_at` integer,
	`access_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `shares_path_idx` ON `shares` (`path`);--> statement-breakpoint
CREATE INDEX `shares_active_idx` ON `shares` (`active`);--> statement-breakpoint
CREATE INDEX `shares_created_at_idx` ON `shares` (`created_at`);