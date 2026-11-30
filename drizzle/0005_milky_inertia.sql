PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_recurring` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`amount` integer NOT NULL,
	`account_id` integer NOT NULL,
	`to_account_id` integer,
	`category_id` integer,
	`note` text,
	`frequency` text DEFAULT 'monthly' NOT NULL,
	`day_of_month` integer,
	`day_of_week` integer,
	`month_of_year` integer,
	`handled_month` text,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`to_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_recurring`("id", "type", "amount", "account_id", "to_account_id", "category_id", "note", "frequency", "day_of_month", "day_of_week", "month_of_year", "handled_month") SELECT "id", "type", "amount", "account_id", NULL, "category_id", "note", 'monthly', "day_of_month", NULL, NULL, "handled_month" FROM `recurring`;--> statement-breakpoint
DROP TABLE `recurring`;--> statement-breakpoint
ALTER TABLE `__new_recurring` RENAME TO `recurring`;--> statement-breakpoint
PRAGMA foreign_keys=ON;