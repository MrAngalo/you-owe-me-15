CREATE TABLE `receipt_allocations` (
	`id` text PRIMARY KEY NOT NULL,
	`line_id` text NOT NULL,
	`participant_id` text,
	`percent` integer NOT NULL,
	FOREIGN KEY (`line_id`) REFERENCES `receipt_lines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`participant_id`) REFERENCES `receipt_participants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `receipt_allocations_line_id_idx` ON `receipt_allocations` (`line_id`);--> statement-breakpoint
ALTER TABLE `receipt_participants` ADD `position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` DROP COLUMN `version`;