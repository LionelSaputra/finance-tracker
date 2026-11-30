import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const accounts = sqliteTable("accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["spending", "savings", "emergency", "trading"] }).notNull(),
  openingBalance: integer("opening_balance").notNull().default(0),
  targetAmount: integer("target_amount"),
  targetDate: text("target_date"),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const categories = sqliteTable(
  "categories",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["income", "expense"] }).notNull(),
    group: text("category_group", { enum: ["needs", "wants"] }),
    monthlyBudget: integer("monthly_budget"),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [uniqueIndex("categories_name_kind").on(t.name, t.kind)],
);

export const transactions = sqliteTable(
  "transactions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    occurredOn: text("occurred_on").notNull(),
    type: text("type", { enum: ["income", "expense", "transfer"] }).notNull(),
    amount: integer("amount").notNull(),
    accountId: integer("account_id").notNull().references(() => accounts.id),
    toAccountId: integer("to_account_id").references(() => accounts.id),
    categoryId: integer("category_id").references(() => categories.id),
    note: text("note"),
    source: text("source", { enum: ["manual", "trading"] }).notNull().default("manual"),
    externalId: text("external_id").unique(),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [check("amount_positive", sql`${t.amount} > 0`), index("transactions_occurred_on").on(t.occurredOn)],
);

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  emergencyMonths: integer("emergency_months").notNull().default(6),
  passwordHash: text("password_hash"),
  aiApiKey: text("ai_api_key"),
  aiModel: text("ai_model"),
  aiBaseUrl: text("ai_base_url"),
});

export const aiInsights = sqliteTable("ai_insights", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  month: text("month").notNull(),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  model: text("model").notNull(),
  summaryJson: text("summary_json").notNull(),
  resultJson: text("result_json").notNull(),
  inputTokens: integer("input_tokens").notNull(),
  outputTokens: integer("output_tokens").notNull(),
});

/** A recurring entry (salary, subscription, instalment, transfer) suggested on its schedule until posted or skipped for that period. */
export const recurring = sqliteTable("recurring", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type", { enum: ["income", "expense", "transfer"] }).notNull(),
  amount: integer("amount").notNull(),
  accountId: integer("account_id").notNull().references(() => accounts.id),
  toAccountId: integer("to_account_id").references(() => accounts.id),
  categoryId: integer("category_id").references(() => categories.id),
  note: text("note"),
  frequency: text("frequency", { enum: ["monthly", "weekly", "yearly"] }).notNull().default("monthly"),
  dayOfMonth: integer("day_of_month"),
  dayOfWeek: integer("day_of_week"),
  monthOfYear: integer("month_of_year"),
  handledMonth: text("handled_month"),
});

/** Per-month budget override for an expense category; null amount explicitly clears a default budget for that month. */
export const categoryBudgets = sqliteTable(
  "category_budgets",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    categoryId: integer("category_id").notNull().references(() => categories.id),
    month: text("month").notNull(),
    amount: integer("amount"),
  },
  (t) => [
    uniqueIndex("category_budgets_category_month").on(t.categoryId, t.month),
    check("category_budgets_amount_non_negative", sql`${t.amount} IS NULL OR ${t.amount} >= 0`),
  ],
);

/** Dated reconciliation log applied on occurredOn instead of mutating opening_balance retroactively. */
export const balanceAdjustments = sqliteTable(
  "balance_adjustments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    accountId: integer("account_id").notNull().references(() => accounts.id),
    occurredOn: text("occurred_on").notNull(),
    delta: integer("delta").notNull(),
    actualBalance: integer("actual_balance").notNull(),
    note: text("note"),
    createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [index("balance_adjustments_account_occurred").on(t.accountId, t.occurredOn)],
);

/** Case-insensitive substring rule for auto-categorizing imported transactions. */
export const categoryRules = sqliteTable("category_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  keyword: text("keyword").notNull(),
  categoryId: integer("category_id").notNull().references(() => categories.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

export type Account = typeof accounts.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type Settings = typeof settings.$inferSelect;
export type Recurring = typeof recurring.$inferSelect;
export type CategoryBudget = typeof categoryBudgets.$inferSelect;
export type BalanceAdjustment = typeof balanceAdjustments.$inferSelect;
export type CategoryRule = typeof categoryRules.$inferSelect;
