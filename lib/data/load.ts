import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { accounts, balanceAdjustments, categories, categoryBudgets, settings, transactions } from "../db/schema";
import type { FinanceData } from "../finance";
import { settingsInputSchema, type SettingsInput } from "../validation";

export function loadAccounts(db: Db) {
  return db.select().from(accounts).all();
}

export function loadCategories(db: Db) {
  return db.select().from(categories).all();
}

export function loadSettings(db: Db) {
  // Explicit columns: the password hash and AI API key never travel with app data.
  return db.select({ id: settings.id, emergencyMonths: settings.emergencyMonths }).from(settings).where(eq(settings.id, 1)).get() ?? { id: 1, emergencyMonths: 6 };
}

export function loadFinanceData(db: Db): FinanceData {
  return {
    accounts: loadAccounts(db),
    categories: loadCategories(db),
    txns: db.select().from(transactions).all(),
    budgetHistory: db.select().from(categoryBudgets).all(),
    adjustments: db.select().from(balanceAdjustments).all(),
    settings: loadSettings(db),
  };
}

export function updateSettings(db: Db, input: SettingsInput): void {
  const { emergencyMonths } = settingsInputSchema.parse(input);
  db.insert(settings).values({ id: 1, emergencyMonths }).onConflictDoUpdate({ target: settings.id, set: { emergencyMonths } }).run();
}
