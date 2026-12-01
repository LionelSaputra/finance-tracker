import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb, type Db } from "../db";
import { migrateDb } from "../db/migrate";
import { accounts } from "../db/schema";
import { seedDefaults } from "../db/seed";
import { archiveAccount, createAccount } from "./accounts";
import { loadFinanceData } from "./load";
import {
  createRecurring,
  deleteRecurring,
  dueDate,
  dueRecurring,
  handleRecurring,
  isoWeekDate,
  isoWeekOf,
  listRecurring,
  recurringScheduleLabel,
  updateRecurring,
} from "./recurring";

let db: Db;
let bank: number;
let rdn: number;
const catId = (name: string) => loadFinanceData(db).categories.find((c) => c.name === name)!.id;

beforeEach(() => {
  db = createDb(":memory:");
  migrateDb(db);
  seedDefaults(db);
  bank = createAccount(db, { name: "BCA", kind: "spending", openingBalance: 0 });
  rdn = createAccount(db, { name: "RDN", kind: "trading", openingBalance: 0 });
});

describe("recurring entries", () => {
  it("clamps the day to the month's length", () => {
    expect(dueDate({ dayOfMonth: 31 }, "2026-11")).toBe("2026-11-30");
    expect(dueDate({ dayOfMonth: 31 }, "2028-02")).toBe("2028-02-29");
    expect(dueDate({ frequency: "yearly", monthOfYear: 2, dayOfMonth: 29 }, "2026")).toBe("2026-02-28");
    expect(dueDate({ frequency: "yearly", monthOfYear: 2, dayOfMonth: 29 }, "2028")).toBe("2028-02-29");
  });

  it("becomes due on its day, posts once on the due date, and comes back next month", () => {
    const id = createRecurring(db, { type: "expense", amount: 186_000, accountId: bank, categoryId: catId("Langganan"), note: "Netflix", dayOfMonth: 25 });
    expect(dueRecurring(db, "2026-11-24")).toHaveLength(0);
    expect(dueRecurring(db, "2026-11-27").map((r) => r.note)).toEqual(["Netflix"]);
    handleRecurring(db, id, "2026-11", "2026-11-27", "post");
    handleRecurring(db, id, "2026-11", "2026-11-27", "post");
    const txns = loadFinanceData(db).txns;
    expect(txns).toHaveLength(1);
    expect(txns[0]).toMatchObject({ occurredOn: "2026-11-25", amount: 186_000, note: "Netflix" });
    expect(dueRecurring(db, "2026-11-30")).toHaveLength(0);
    expect(dueRecurring(db, "2026-12-26")).toHaveLength(1);
  });

  it("can be skipped for a month without recording anything", () => {
    const id = createRecurring(db, { type: "income", amount: 8_000_000, accountId: bank, categoryId: catId("Gaji"), note: null, dayOfMonth: 1 });
    handleRecurring(db, id, "2026-11", "2026-11-05", "skip");
    expect(dueRecurring(db, "2026-11-05")).toHaveLength(0);
    expect(loadFinanceData(db).txns).toHaveLength(0);
  });

  it("still shows last month's entry when the app was not opened in time, then this month's", () => {
    const id = createRecurring(db, { type: "income", amount: 8_000_000, accountId: bank, categoryId: catId("Gaji"), note: "Gaji", dayOfMonth: 25 });
    handleRecurring(db, id, "2026-09", "2026-09-26", "post");
    // October was never opened; on 2 November October's salary is still waiting.
    expect(dueRecurring(db, "2026-11-02").map((r) => r.pendingPeriod)).toEqual(["2026-10"]);
    handleRecurring(db, id, "2026-10", "2026-11-02", "post");
    expect(loadFinanceData(db).txns.map((t) => t.occurredOn)).toEqual(["2026-09-25", "2026-10-25"]);
    expect(dueRecurring(db, "2026-11-02")).toHaveLength(0);
    expect(dueRecurring(db, "2026-11-25").map((r) => r.pendingPeriod)).toEqual(["2026-11"]);
    // A stale tap for a month already handled does nothing.
    handleRecurring(db, id, "2026-10", "2026-11-25", "post");
    expect(loadFinanceData(db).txns).toHaveLength(2);
  });

  it("rejects a category of the wrong kind and an impossible day", () => {
    const base = { type: "expense" as const, amount: 10_000, accountId: bank, categoryId: catId("Gaji"), note: null, dayOfMonth: 5 };
    expect(() => createRecurring(db, base)).toThrow("Kategori tidak cocok dengan tipe transaksi");
    expect(() => createRecurring(db, { ...base, categoryId: catId("Makan"), dayOfMonth: 32 })).toThrow("Tanggal harus 1 sampai 31");
  });

  it("supports transfer recurring entries and posts real transfer transactions", () => {
    const id = createRecurring(db, {
      type: "transfer",
      amount: 1_500_000,
      accountId: bank,
      toAccountId: rdn,
      categoryId: null,
      note: "Top up RDN",
      frequency: "monthly",
      dayOfMonth: 5,
    });
    const rows = listRecurring(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "transfer",
      accountName: "BCA",
      toAccountName: "RDN",
      categoryName: null,
      toAccountId: rdn,
      categoryId: null,
    });

    const due = dueRecurring(db, "2026-11-06");
    expect(due).toHaveLength(1);
    expect(due[0].dueOn).toBe("2026-11-05");
    handleRecurring(db, id, due[0].pendingPeriod, "2026-11-06", "post");
    const txns = loadFinanceData(db).txns;
    expect(txns).toHaveLength(1);
    expect(txns[0]).toMatchObject({
      type: "transfer",
      amount: 1_500_000,
      accountId: bank,
      toAccountId: rdn,
      categoryId: null,
      occurredOn: "2026-11-05",
      note: "Top up RDN",
    });

    // Validation errors for transfer
    expect(() =>
      createRecurring(db, { type: "transfer", amount: 50_000, accountId: bank, toAccountId: bank, dayOfMonth: 1 }),
    ).toThrow("Transfer butuh akun tujuan yang berbeda");
    expect(() =>
      createRecurring(db, { type: "transfer", amount: 50_000, accountId: bank, toAccountId: rdn, categoryId: catId("Makan"), dayOfMonth: 1 }),
    ).toThrow("Transfer tidak memakai kategori");
  });

  it("supports editing recurring entries including switching type and frequency", () => {
    const id = createRecurring(db, {
      type: "expense",
      amount: 100_000,
      accountId: bank,
      categoryId: catId("Langganan"),
      note: "Old",
      frequency: "monthly",
      dayOfMonth: 10,
    });
    handleRecurring(db, id, "2026-11", "2026-11-12", "skip");

    // Edit same frequency keeps handledMonth
    updateRecurring(db, id, {
      type: "expense",
      amount: 150_000,
      accountId: bank,
      categoryId: catId("Langganan"),
      note: "Updated",
      frequency: "monthly",
      dayOfMonth: 10,
    });
    expect(listRecurring(db)[0]).toMatchObject({ amount: 150_000, note: "Updated", handledMonth: "2026-11" });
    expect(dueRecurring(db, "2026-11-12")).toHaveLength(0);

    // Switching frequency to weekly & type to transfer clears handledMonth
    updateRecurring(db, id, {
      type: "transfer",
      amount: 250_000,
      accountId: bank,
      toAccountId: rdn,
      categoryId: null,
      note: "Weekly DCA",
      frequency: "weekly",
      dayOfWeek: 1, // Senin
    });
    expect(listRecurring(db)[0]).toMatchObject({
      type: "transfer",
      frequency: "weekly",
      dayOfWeek: 1,
      dayOfMonth: null,
      monthOfYear: null,
      toAccountId: rdn,
      categoryId: null,
      handledMonth: null,
    });

    expect(() =>
      updateRecurring(db, 9999, { type: "expense", amount: 10_000, accountId: bank, categoryId: catId("Makan"), dayOfMonth: 1 }),
    ).toThrow("Transaksi rutin tidak ditemukan");
  });

  it("supports weekly recurring entries with ISO week math, due, post, skip, and 1-week lookback", () => {
    // 2025-12-29 is Monday of 2026-W01
    expect(isoWeekOf("2025-12-29")).toBe("2026-W01");
    expect(isoWeekDate("2026-W01", 1)).toBe("2025-12-29");
    expect(isoWeekDate("2026-W01", 7)).toBe("2026-01-04");

    // 2026-11-04 is Wednesday (dayOfWeek = 3), ISO week 2026-W45
    const id = createRecurring(db, {
      type: "expense",
      amount: 50_000,
      accountId: bank,
      categoryId: catId("Makan"),
      note: "Kopi mingguan",
      frequency: "weekly",
      dayOfWeek: 3,
    });

    expect(dueRecurring(db, "2026-11-03")).toHaveLength(0); // Tuesday
    const dueW45 = dueRecurring(db, "2026-11-04"); // Wednesday
    expect(dueW45).toHaveLength(1);
    expect(dueW45[0].pendingPeriod).toBe("2026-W45");
    expect(dueW45[0].dueOn).toBe("2026-11-04");

    handleRecurring(db, id, "2026-W45", "2026-11-05", "post");
    expect(loadFinanceData(db).txns[0]).toMatchObject({ occurredOn: "2026-11-04", amount: 50_000 });
    expect(dueRecurring(db, "2026-11-08")).toHaveLength(0); // Sunday of W45

    // Skip W46 (2026-11-11 is Wednesday of W46)
    const dueW46 = dueRecurring(db, "2026-11-12");
    expect(dueW46.map((r) => r.pendingPeriod)).toEqual(["2026-W46"]);
    handleRecurring(db, id, "2026-W46", "2026-11-12", "skip");
    expect(loadFinanceData(db).txns).toHaveLength(1);

    // Missed W47; on Monday of W48 (2026-11-23), W47 is still waiting via 1-week lookback
    const dueLookback = dueRecurring(db, "2026-11-23");
    expect(dueLookback.map((r) => [r.pendingPeriod, r.dueOn])).toEqual([["2026-W47", "2026-11-18"]]);

    expect(() =>
      createRecurring(db, { type: "expense", amount: 10_000, accountId: bank, categoryId: catId("Makan"), frequency: "weekly", dayOfWeek: 8 }),
    ).toThrow("Hari harus 1 sampai 7");
  });

  it("supports yearly recurring entries with due, post, skip, and 1-year lookback", () => {
    const id = createRecurring(db, {
      type: "expense",
      amount: 1_200_000,
      accountId: bank,
      categoryId: catId("Langganan"),
      note: "Domain tahunan",
      frequency: "yearly",
      monthOfYear: 3,
      dayOfMonth: 15,
    });

    expect(dueRecurring(db, "2026-03-14")).toHaveLength(0);
    const due2026 = dueRecurring(db, "2026-03-20");
    expect(due2026).toHaveLength(1);
    expect(due2026[0]).toMatchObject({ pendingPeriod: "2026", dueOn: "2026-03-15" });

    handleRecurring(db, id, "2026", "2026-03-20", "post");
    expect(loadFinanceData(db).txns[0]).toMatchObject({ occurredOn: "2026-03-15", amount: 1_200_000 });
    expect(dueRecurring(db, "2026-12-31")).toHaveLength(0);

    // Next year
    expect(dueRecurring(db, "2027-03-14")).toHaveLength(0);
    expect(dueRecurring(db, "2027-03-15").map((r) => r.pendingPeriod)).toEqual(["2027"]);
    handleRecurring(db, id, "2027", "2027-03-15", "skip");
    expect(loadFinanceData(db).txns).toHaveLength(1);

    // Missed 2028; in early 2029, 2028 is still due via 1-year lookback
    expect(dueRecurring(db, "2029-01-10").map((r) => [r.pendingPeriod, r.dueOn])).toEqual([["2028", "2028-03-15"]]);

    expect(() =>
      createRecurring(db, {
        type: "expense",
        amount: 10_000,
        accountId: bank,
        categoryId: catId("Makan"),
        frequency: "yearly",
        monthOfYear: 13,
        dayOfMonth: 1,
      }),
    ).toThrow("Bulan harus 1 sampai 12");
  });

  it("protects archived accounts in archiveAccount and skips archived accounts in dueRecurring", () => {
    const id = createRecurring(db, {
      type: "transfer",
      amount: 500_000,
      accountId: bank,
      toAccountId: rdn,
      frequency: "monthly",
      dayOfMonth: 1,
    });

    // Neither source nor destination account can be archived while referenced by recurring
    expect(() => archiveAccount(db, bank)).toThrow("Akun masih dipakai di transaksi rutin");
    expect(() => archiveAccount(db, rdn)).toThrow("Akun masih dipakai di transaksi rutin");

    // Defense in depth: if an account is archived directly in DB, dueRecurring skips it
    db.update(accounts).set({ archived: true }).where(eq(accounts.id, rdn)).run();
    expect(dueRecurring(db, "2026-11-10")).toHaveLength(0);
    db.update(accounts).set({ archived: false }).where(eq(accounts.id, rdn)).run();
    expect(dueRecurring(db, "2026-11-10")).toHaveLength(1);

    // Once recurring entry is deleted, archiving succeeds
    deleteRecurring(db, id);
    expect(() => archiveAccount(db, rdn)).not.toThrow();
  });

  it("formats human-readable Indonesian schedule labels", () => {
    expect(recurringScheduleLabel({ frequency: "monthly", dayOfMonth: 25, dayOfWeek: null, monthOfYear: null })).toBe("Tiap tgl 25");
    expect(recurringScheduleLabel({ frequency: "weekly", dayOfMonth: null, dayOfWeek: 1, monthOfYear: null })).toBe("Tiap Senin");
    expect(recurringScheduleLabel({ frequency: "yearly", dayOfMonth: 17, dayOfWeek: null, monthOfYear: 8 })).toBe("Tiap 17 Agt");
  });
});
