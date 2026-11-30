CREATE TABLE `balance_adjustments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` integer NOT NULL,
	`occurred_on` text NOT NULL,
	`delta` integer NOT NULL,
	`actual_balance` integer NOT NULL,
	`note` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `balance_adjustments_account_occurred` ON `balance_adjustments` (`account_id`,`occurred_on`);--> statement-breakpoint
CREATE TABLE `category_budgets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`category_id` integer NOT NULL,
	`month` text NOT NULL,
	`amount` integer,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "category_budgets_amount_non_negative" CHECK("category_budgets"."amount" IS NULL OR "category_budgets"."amount" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `category_budgets_category_month` ON `category_budgets` (`category_id`,`month`);