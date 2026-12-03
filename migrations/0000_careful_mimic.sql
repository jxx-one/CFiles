CREATE TABLE `dav_locks` (
	`token` text PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`depth` text NOT NULL,
	`owner` text,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `files` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`kind` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`content_type` text,
	`r2_key` text,
	`etag` text,
	`is_public` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `files_parent_name_key_unique` ON `files` (`parent_id`,`name_key`);--> statement-breakpoint
CREATE INDEX `files_parent_id_idx` ON `files` (`parent_id`);--> statement-breakpoint
CREATE INDEX `files_name_idx` ON `files` (`name`);--> statement-breakpoint
CREATE INDEX `files_is_public_idx` ON `files` (`is_public`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `upload_parts` (
	`session_id` text NOT NULL,
	`part_number` integer NOT NULL,
	`etag` text,
	`size` integer,
	`completed_at` integer,
	PRIMARY KEY(`session_id`, `part_number`)
);
--> statement-breakpoint
CREATE TABLE `uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text NOT NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`content_type` text,
	`r2_key` text NOT NULL,
	`kind` text NOT NULL,
	`s3_upload_id` text,
	`fingerprint` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
