import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { todayJakarta } from "../dates";
import { createDb, type Db } from "../db";
import { migrateDb } from "../db/migrate";
import { transactions } from "../db/schema";
import { seedDefaults } from "../db/seed";
import { accountBalances } from "../finance";
import { MAX_AMOUNT } from "../money";
import { categoryInputSchema, txnInputSchema } from "../validation";
import { adjustBalance, archiveAccount, createAccount } from "./accounts";
import { createCategory, listCategoriesByUsage, setMonthlyBudget } from "./categories";
import { loadAccounts, loadCategories, loadFinanceData, loadSettings, updateSettings } from "./load";
import { createTransaction, deleteTransaction, lastUsedAccountId, listTransactions, recapStatus, updateTransaction } from "./transactions";

let db: Db;
let dompet: number;
let bank: number;
const catId = (name: string) => loadFinanceData(db).categories.find((c) => c.name === name)!.id;
const expense = () => ({ occurredOn: "2026-11-20", type: "expense" as const, amount: 25_000, accountId: dompet, categoryId: catId("Makan") });
const balanceOf = (id: number) => accountBalances(loadFinanceData(db)).get(id);

beforeEach(() => {
  db = createDb(":memory:");
  migrateDb(db);
  seedDefaults(db);
  dompet = createAccount(db, { name: "Dompet", kind: "spending", openingBalance: 0 });
  bank = createAccount(db, { name: "BCA", kind: "spending", openingBalance: 1_000_000 });
});

describe("validation", () => {
  it("rejects bad amounts and impossible dates", () => {
    for (const amount of [0, 1.5, MAX_AMOUNT + 1]) expect(() => txnInputSchema.parse({ ...expense(), amount })).toThrow();
    expect(() => txnInputSchema.parse({ ...expense(), occurredOn: "2026-02-30" })).toThrow();
  });
  it("does not allow a group on income categories", () => {
    expect(() => categoryInputSchema.parse({ name: "Gaji 2", kind: "income", group: "needs", monthlyBudget: null })).toThrow();
  });
});

describe("transactions", () => {
  it("rejects a category whose kind does not match the type", () => {
    expect(() => createTransaction(db, { ...expense(), categoryId: catId("Gaji") })).toThrow("Kategori tidak cocok dengan tipe transaksi");
  });

  it("rejects transfers to the same account or with a category", () => {
    const transfer = { occurredOn: "2026-11-20", type: "transfer" as const, amount: 10_000, accountId: bank, toAccountId: bank };
    expect(() => createTransaction(db, transfer)).toThrow("Transfer butuh akun tujuan yang berbeda");
    expect(() => createTransaction(db, { ...transfer, toAccountId: dompet, categoryId: catId("Makan") })).toThrow("Transfer tidak memakai kategori");
  });

  it("returns the existing row for a repeated externalId", () => {
    const a = createTransaction(db, { ...expense(), externalId: "t-1" }, "trading");
    expect(a.duplicate).toBe(false);
    expect(createTransaction(db, { ...expense(), externalId: "t-1" }, "trading")).toEqual({ id: a.id, duplicate: true });
    expect(loadFinanceData(db).txns).toHaveLength(1);
    expect(loadFinanceData(db).txns[0].source).toBe("trading");
  });

  it("answers a retry as duplicate even if the account was archived since", () => {
    const lama = createAccount(db, { name: "Lama", kind: "spending", openingBalance: 50_000 });
    const first = createTransaction(db, { ...expense(), accountId: lama, amount: 50_000, externalId: "t-9" }, "trading");
    archiveAccount(db, lama);
    expect(createTransaction(db, { ...expense(), accountId: lama, amount: 50_000, externalId: "t-9" }, "trading")).toEqual({ id: first.id, duplicate: true });
  });

  it("rejects unknown and archived accounts", () => {
    expect(() => createTransaction(db, { ...expense(), accountId: 999 })).toThrow("Akun tidak ditemukan");
    const old = createAccount(db, { name: "Lama", kind: "spending", openingBalance: 0 });
    archiveAccount(db, old);
    expect(() => createTransaction(db, { ...expense(), accountId: old })).toThrow("Akun sudah diarsip");
  });

  it("updates, lists and deletes transactions", () => {
    const { id } = createTransaction(db, expense());
    createTransaction(db, { ...expense(), occurredOn: "2026-10-31" });
    updateTransaction(db, id, { ...expense(), amount: 30_000, note: "nasi" });
    const rows = listTransactions(db, { month: "2026-11" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 30_000, note: "nasi", accountName: "Dompet", categoryName: "Makan" });
    expect(() => updateTransaction(db, 999, expense())).toThrow("Transaksi tidak ditemukan");
    deleteTransaction(db, id);
    expect(listTransactions(db, { month: "2026-11" })).toHaveLength(0);
  });

  it("refuses to edit or delete transactions of an archived account", () => {
    const lama = createAccount(db, { name: "Lama", kind: "spending", openingBalance: 50_000 });
    const spent = createTransaction(db, { ...expense(), accountId: lama, amount: 50_000 });
    const moved = createTransaction(db, { occurredOn: "2026-11-21", type: "transfer", amount: 10_000, accountId: bank, toAccountId: lama });
    createTransaction(db, { ...expense(), accountId: lama, amount: 10_000 });
    archiveAccount(db, lama);
    expect(() => updateTransaction(db, spent.id, { ...expense(), accountId: bank })).toThrow("Akun sudah diarsip");
    expect(() => deleteTransaction(db, spent.id)).toThrow("Akun sudah diarsip");
    expect(() => deleteTransaction(db, moved.id)).toThrow("Akun sudah diarsip");
    expect(balanceOf(lama)).toBe(0);
    expect(() => deleteTransaction(db, 999)).toThrow("Transaksi tidak ditemukan");
  });

  it("remembers the last account the user picked, not the trading app's", () => {
    expect(lastUsedAccountId(db)).toBeNull();
    createTransaction(db, { ...expense(), accountId: bank });
    expect(lastUsedAccountId(db)).toBe(bank);
    const broker = createAccount(db, { name: "Broker", kind: "trading", openingBalance: 0 });
    createTransaction(db, { occurredOn: "2026-11-22", type: "income", amount: 5_000, accountId: broker, categoryId: catId("Profit Trading"), externalId: "p1" }, "trading");
    expect(lastUsedAccountId(db)).toBe(bank);
    const lama = createAccount(db, { name: "Lama", kind: "spending", openingBalance: 25_000 });
    createTransaction(db, { ...expense(), accountId: lama });
    archiveAccount(db, lama);
    expect(lastUsedAccountId(db)).toBe(bank);
  });

  it("reports the last manual entry and today's count in WIB, ignoring the trading app", () => {
    expect(recapStatus(db, "2026-11-27")).toBeNull();
    const a = createTransaction(db, { ...expense(), accountId: bank }).id;
    const b = createTransaction(db, { ...expense(), accountId: bank }).id;
    const broker = createAccount(db, { name: "Broker", kind: "trading", openingBalance: 0 });
    createTransaction(db, { occurredOn: "2026-11-27", type: "income", amount: 5_000, accountId: broker, categoryId: catId("Profit Trading"), externalId: "p2" }, "trading");
    // 26 Nov 18:30 UTC is already 27 Nov 01:30 WIB; 26 Nov 16:00 UTC is still 26 Nov in Jakarta.
    db.update(transactions).set({ createdAt: "2026-11-26 16:00:00" }).where(eq(transactions.id, a)).run();
    db.update(transactions).set({ createdAt: "2026-11-26 18:30:00" }).where(eq(transactions.id, b)).run();
    expect(recapStatus(db, "2026-11-27")).toEqual({ lastAt: "2026-11-26 18:30:00", todayCount: 1 });
  });
});

describe("accounts", () => {
  it("records a dated reconciliation adjustment without mutating openingBalance or past balances", () => {
    createTransaction(db, { ...expense(), occurredOn: "2026-11-20", amount: 300_000 });
    adjustBalance(db, dompet, 1_000_000, "Cek fisik dompet", "2026-11-25");
    const loaded = loadFinanceData(db);
    // Opening balance and historical balance before the adjustment date remain untouched.
    expect(loaded.accounts.find((a) => a.id === dompet)?.openingBalance).toBe(0);
    expect(accountBalances(loaded, "2026-11-24").get(dompet)).toBe(-300_000);
    expect(accountBalances(loaded, "2026-11-25").get(dompet)).toBe(1_000_000);
    expect(balanceOf(dompet)).toBe(1_000_000);
    expect(loaded.adjustments).toHaveLength(1);
    expect(loaded.adjustments![0]).toMatchObject({
      accountId: dompet,
      occurredOn: "2026-11-25",
      delta: 1_300_000,
      actualBalance: 1_000_000,
      note: "Cek fisik dompet",
    });
  });

  it("adjusts against today's balance, not future-dated entries", () => {
    createTransaction(db, { ...expense(), occurredOn: "2999-01-01", amount: 300_000 });
    adjustBalance(db, dompet, 1_000_000);
    const loaded = loadFinanceData(db);
    expect(loaded.accounts.find((a) => a.id === dompet)?.openingBalance).toBe(0);
    expect(accountBalances(loaded, todayJakarta()).get(dompet)).toBe(1_000_000);
    expect(loaded.adjustments?.[0]).toMatchObject({ accountId: dompet, occurredOn: todayJakarta(), delta: 1_000_000, actualBalance: 1_000_000, note: null });
  });

  it("refuses to archive an account with money coming in later", () => {
    const nanti = createAccount(db, { name: "Nanti", kind: "spending", openingBalance: 0 });
    createTransaction(db, { occurredOn: "2999-01-01", type: "income", amount: 10_000, accountId: nanti, categoryId: catId("Gaji") });
    expect(() => archiveAccount(db, nanti)).toThrow("Saldo harus 0 sebelum akun diarsip");
  });

  it("refuses to archive an account that still holds money", () => {
    const sisa = createAccount(db, { name: "Sisa", kind: "spending", openingBalance: 50_000 });
    expect(() => archiveAccount(db, sisa)).toThrow("Saldo harus 0 sebelum akun diarsip");
    adjustBalance(db, sisa, 0);
    archiveAccount(db, sisa);
    expect(loadFinanceData(db).accounts.find((a) => a.id === sisa)?.archived).toBe(true);
    expect(() => adjustBalance(db, sisa, 10_000)).toThrow("Akun sudah diarsip");
  });
});

describe("categories and settings", () => {
  it("rejects duplicate category names of the same kind", () => {
    expect(() => createCategory(db, { name: "Makan", kind: "expense", group: "needs", monthlyBudget: null })).toThrow("Kategori sudah ada");
  });

  it("stores per-month budgets without altering other months or the default", () => {
    const makanId = catId("Makan");
    setMonthlyBudget(db, makanId, "2026-11", 2_000_000);
    setMonthlyBudget(db, makanId, "2026-12", 3_500_000);
    // Updating Dec again overwrites Dec in place without touching Nov.
    setMonthlyBudget(db, makanId, "2026-12", 4_000_000);
    let history = loadFinanceData(db).budgetHistory ?? [];
    expect(history.filter((b) => b.categoryId === makanId)).toHaveLength(2);
    expect(history.find((b) => b.categoryId === makanId && b.month === "2026-11")?.amount).toBe(2_000_000);
    expect(history.find((b) => b.categoryId === makanId && b.month === "2026-12")?.amount).toBe(4_000_000);

    // Clearing Dec stores null for Dec while Nov stays 2.000.000.
    setMonthlyBudget(db, makanId, "2026-12", null);
    history = loadFinanceData(db).budgetHistory ?? [];
    expect(history.find((b) => b.categoryId === makanId && b.month === "2026-11")?.amount).toBe(2_000_000);
    expect(history.find((b) => b.categoryId === makanId && b.month === "2026-12")?.amount).toBeNull();

    // Validation guards.
    expect(() => setMonthlyBudget(db, makanId, "2026-13", 100_000)).toThrow("Bulan tidak valid");
    expect(() => setMonthlyBudget(db, makanId, "2026-12", -1)).toThrow("Budget tidak valid");
    expect(() => setMonthlyBudget(db, catId("Gaji"), "2026-12", 100_000)).toThrow("Budget hanya untuk kategori pengeluaran");
    expect(() => setMonthlyBudget(db, 9999, "2026-12", 100_000)).toThrow("Kategori tidak ditemukan");
  });

  it("orders categories by recent usage", () => {
    const today = todayJakarta();
    for (let i = 0; i < 3; i++) createTransaction(db, { ...expense(), occurredOn: today, categoryId: catId("Hiburan") });
    createTransaction(db, { ...expense(), occurredOn: today, categoryId: catId("Transportasi") });
    const names = listCategoriesByUsage(db, "expense").map((c) => c.name);
    expect(names.indexOf("Hiburan")).toBeLessThan(names.indexOf("Transportasi"));
    expect(names.indexOf("Transportasi")).toBeLessThan(names.indexOf("Makan"));
  });

  it("updates settings", () => {
    updateSettings(db, { emergencyMonths: 3 });
    expect(loadFinanceData(db).settings.emergencyMonths).toBe(3);
  });

  it("loads accounts, categories and settings via lightweight loaders", () => {
    expect(loadAccounts(db).map((a) => a.name)).toEqual(["Dompet", "BCA"]);
    expect(loadCategories(db).some((c) => c.name === "Makan")).toBe(true);
    expect(loadSettings(db)).toEqual({ id: 1, emergencyMonths: 6 });
    updateSettings(db, { emergencyMonths: 9 });
    expect(loadSettings(db)).toEqual({ id: 1, emergencyMonths: 9 });
  });
});

describe("transaction search", () => {
  it("searches every month by note, category, account (including transfer destination) or exact amount, and treats % literally", () => {
    const tabungan = createAccount(db, { name: "Tabungan Mandiri", kind: "savings", openingBalance: 0 });
    createTransaction(db, { ...expense(), occurredOn: "2026-09-02", note: "Bensin motor" });
    createTransaction(db, { ...expense(), occurredOn: "2026-11-03", amount: 500_000, categoryId: catId("Hiburan"), note: "Diskon 50% konser" });
    createTransaction(db, { ...expense(), occurredOn: "2026-11-04", accountId: bank, note: null });
    createTransaction(db, { occurredOn: "2026-11-05", type: "transfer", amount: 250_000, accountId: bank, toAccountId: tabungan, note: "Setor bulanan" });
    const notes = (q: string) => listTransactions(db, { month: "2026-11", q }).map((r) => r.note);
    expect(notes("bensin")).toEqual(["Bensin motor"]);
    expect(notes("HIBURAN")).toEqual(["Diskon 50% konser"]);
    expect(notes("500.000")).toEqual(["Diskon 50% konser"]);
    expect(notes("50%")).toEqual(["Diskon 50% konser"]);
    expect(listTransactions(db, { month: "2026-11", q: "bca" })).toHaveLength(2);
    expect(notes("mandiri")).toEqual(["Setor bulanan"]);
    expect(notes("tidak-ada")).toEqual([]);
  });
});
