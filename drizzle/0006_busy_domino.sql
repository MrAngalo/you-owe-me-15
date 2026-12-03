CREATE TABLE `receipt_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`receipt_id` text NOT NULL,
	`position` integer NOT NULL,
	`description` text NOT NULL,
	`total_cents` integer NOT NULL,
	`is_adjustment` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`receipt_id`) REFERENCES `receipts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `receipt_lines_receipt_id_idx` ON `receipt_lines` (`receipt_id`);--> statement-breakpoint
-- SQLite cannot add a NOT NULL column without a default to a table with rows, so existing receipts
-- start with an empty date and get the day they were created
ALTER TABLE `receipts` ADD `receipt_date` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `receipts` SET `receipt_date` = date(`created_at`, 'unixepoch');