DROP INDEX `readme_notes_path_unique`;--> statement-breakpoint
ALTER TABLE `readme_notes` ADD `position` text DEFAULT 'top' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `readme_notes_path_position_unique` ON `readme_notes` (`path`,`position`);