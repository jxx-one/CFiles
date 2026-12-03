-- Every API and natural-path lookup assumes the root folder exists. Drizzle
-- cannot model seed data, so this custom migration inserts it. `INSERT OR
-- IGNORE` makes the migration safe to re-run and never duplicates the row.
INSERT OR IGNORE INTO files (
	`id`,
	`parent_id`,
	`name`,
	`name_key`,
	`kind`,
	`size`,
	`is_public`,
	`created_at`,
	`updated_at`
) VALUES (
	'root',
	'',
	'',
	'',
	'folder',
	0,
	0,
	CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
	CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
);
