import { asc, eq } from "drizzle-orm";
import { addMonths, monthRange } from "../dates";
import type { Db } from "../db";
import { accounts, categories, recurring, type Recurring } from "../db/schema";
import { DomainError, txnInputSchema } from "../validation";
import { createTransaction } from "./transactions";

export type RecurringFrequency = Recurring["frequency"];

export type RecurringInput = {
  type: "income" | "expense" | "transfer";
  amount: number;
  accountId: number;
  toAccountId?: number | null;
  categoryId?: number | null;
  note?: string | null;
  frequency?: RecurringFrequency;
  dayOfMonth?: number | null;
  dayOfWeek?: number | null;
  monthOfYear?: number | null;
};

export type RecurringRow = Recurring & {
  accountName: string;
  toAccountName: string | null;
  categoryName: string | null;
};

export type DueRecurring = RecurringRow & {
  pendingPeriod: string;
  /** Alias for pendingPeriod kept for compatibility. */
  pendingMonth: string;
  dueOn: string;
};

const pad = (n: number) => String(n).padStart(2, "0");
const DAY_MS = 86_400_000;

const MONTHLY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const WEEKLY_RE = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/;
const YEARLY_RE = /^\d{4}$/;

const parseUtc = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const formatUtc = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (ymd: string, n: number) => formatUtc(new Date(parseUtc(ymd).getTime() + n * DAY_MS));

/** ISO 8601 week key "YYYY-Www" (Monday = 1 .. Sunday = 7). */
export function isoWeekOf(ymd: string): string {
  const d = parseUtc(ymd);
  const dow = d.getUTCDay() || 7;
  const thu = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 4 - dow));
  const year = thu.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.ceil(((thu.getTime() - jan1) / DAY_MS + 1) / 7);
  return `${year}-W${pad(week)}`;
}

/** Calendar date YYYY-MM-DD for ISO week key "YYYY-Www" and dayOfWeek (1=Mon..7=Sun). */
export function isoWeekDate(weekKey: string, dayOfWeek: number): string {
  const m = WEEKLY_RE.exec(weekKey);
  if (!m) throw new DomainError("Periode mingguan tidak valid");
  const year = Number(m[1]);
  const week = Number(m[2]);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7;
  const week1Mon = Date.UTC(year, 0, 4 - (jan4Dow - 1));
  return formatUtc(new Date(week1Mon + ((week - 1) * 7 + (dayOfWeek - 1)) * DAY_MS));
}

export function addWeeks(weekKey: string, n: number): string {
  return isoWeekOf(addDays(isoWeekDate(weekKey, 1), n * 7));
}

/**
 * The calendar date YYYY-MM-DD the entry falls on in `period`:
 * - monthly ("YYYY-MM"): clamps dayOfMonth to the month's length (31st -> 30th in Nov).
 * - weekly ("YYYY-Www"): dayOfWeek (1=Mon..7=Sun) within that ISO week.
 * - yearly ("YYYY"): monthOfYear + dayOfMonth clamped to that month's length (Feb 29 -> Feb 28 in non-leap years).
 */
export function dueDate(
  r: Pick<Recurring, "dayOfMonth"> & Partial<Pick<Recurring, "frequency" | "dayOfWeek" | "monthOfYear">>,
  period: string,
): string {
  const freq = r.frequency ?? (WEEKLY_RE.test(period) ? "weekly" : YEARLY_RE.test(period) ? "yearly" : "monthly");
  if (freq === "weekly") {
    return isoWeekDate(period, r.dayOfWeek ?? 1);
  }
  if (freq === "yearly") {
    const month = `${period}-${pad(r.monthOfYear ?? 1)}`;
    const last = Number(monthRange(month).end.slice(8));
    return `${month}-${pad(Math.min(r.dayOfMonth ?? 1, last))}`;
  }
  const last = Number(monthRange(period).end.slice(8));
  return `${period}-${pad(Math.min(r.dayOfMonth ?? 1, last))}`;
}

function validatedRecurring(db: Db, input: RecurringInput) {
  const frequency: RecurringFrequency = input.frequency ?? "monthly";
  if (frequency !== "monthly" && frequency !== "weekly" && frequency !== "yearly") {
    throw new DomainError("Frekuensi tidak valid");
  }

  let dayOfMonth: number | null = null;
  let dayOfWeek: number | null = null;
  let monthOfYear: number | null = null;

  if (frequency === "monthly") {
    if (!Number.isInteger(input.dayOfMonth) || input.dayOfMonth! < 1 || input.dayOfMonth! > 31) {
      throw new DomainError("Tanggal harus 1 sampai 31");
    }
    dayOfMonth = input.dayOfMonth!;
  } else if (frequency === "weekly") {
    if (!Number.isInteger(input.dayOfWeek) || input.dayOfWeek! < 1 || input.dayOfWeek! > 7) {
      throw new DomainError("Hari harus 1 sampai 7");
    }
    dayOfWeek = input.dayOfWeek!;
  } else {
    if (!Number.isInteger(input.monthOfYear) || input.monthOfYear! < 1 || input.monthOfYear! > 12) {
      throw new DomainError("Bulan harus 1 sampai 12");
    }
    if (!Number.isInteger(input.dayOfMonth) || input.dayOfMonth! < 1 || input.dayOfMonth! > 31) {
      throw new DomainError("Tanggal harus 1 sampai 31");
    }
    monthOfYear = input.monthOfYear!;
    dayOfMonth = input.dayOfMonth!;
  }

  // Same rules as a real entry, so posting it later cannot fail on bad data.
  txnInputSchema.parse({
    occurredOn: "2026-01-01",
    type: input.type,
    amount: input.amount,
    accountId: input.accountId,
    toAccountId: input.type === "transfer" ? input.toAccountId : null,
    categoryId: input.type === "transfer" ? null : input.categoryId,
    note: input.note ?? null,
  });

  const requireActiveAccount = (id: number) => {
    const a = db.select().from(accounts).where(eq(accounts.id, id)).get();
    if (!a) throw new DomainError("Akun tidak ditemukan");
    if (a.archived) throw new DomainError("Akun sudah diarsip");
  };

  requireActiveAccount(input.accountId);

  let toAccountId: number | null = null;
  let categoryId: number | null = null;

  if (input.type === "transfer") {
    if (input.toAccountId == null || input.toAccountId === input.accountId) {
      throw new DomainError("Transfer butuh akun tujuan yang berbeda");
    }
    if (input.categoryId != null) {
      throw new DomainError("Transfer tidak memakai kategori");
    }
    requireActiveAccount(input.toAccountId);
    toAccountId = input.toAccountId;
  } else {
    const c = input.categoryId == null ? undefined : db.select().from(categories).where(eq(categories.id, input.categoryId)).get();
    if (!c || c.kind !== input.type) throw new DomainError("Kategori tidak cocok dengan tipe transaksi");
    categoryId = input.categoryId!;
  }

  return {
    type: input.type,
    amount: input.amount,
    accountId: input.accountId,
    toAccountId,
    categoryId,
    note: input.note?.trim() || null,
    frequency,
    dayOfMonth,
    dayOfWeek,
    monthOfYear,
  };
}

export function createRecurring(db: Db, input: RecurringInput): number {
  const values = validatedRecurring(db, input);
  return db.insert(recurring).values(values).returning({ id: recurring.id }).get().id;
}

export function updateRecurring(db: Db, id: number, input: RecurringInput): void {
  const existing = db.select().from(recurring).where(eq(recurring.id, id)).get();
  if (!existing) throw new DomainError("Transaksi rutin tidak ditemukan");
  const values = validatedRecurring(db, input);
  // If frequency changed, clear handledMonth so period key format never mismatches.
  const handledMonth = existing.frequency === values.frequency ? existing.handledMonth : null;
  db.update(recurring).set({ ...values, handledMonth }).where(eq(recurring.id, id)).run();
}

export function deleteRecurring(db: Db, id: number): void {
  db.delete(recurring).where(eq(recurring.id, id)).run();
}

export function listRecurring(db: Db): RecurringRow[] {
  const accName = new Map(db.select({ id: accounts.id, name: accounts.name }).from(accounts).all().map((a) => [a.id, a.name]));
  const catName = new Map(db.select({ id: categories.id, name: categories.name }).from(categories).all().map((c) => [c.id, c.name]));
  return db
    .select()
    .from(recurring)
    .orderBy(asc(recurring.frequency), asc(recurring.monthOfYear), asc(recurring.dayOfMonth), asc(recurring.dayOfWeek), asc(recurring.id))
    .all()
    .map((r) => ({
      ...r,
      accountName: accName.get(r.accountId) ?? "?",
      toAccountName: r.toAccountId == null ? null : (accName.get(r.toAccountId) ?? "?"),
      categoryName: r.categoryId == null ? null : (catName.get(r.categoryId) ?? "?"),
    }));
}

/**
 * The oldest period not yet posted or skipped, looking back at most one period, so an entry missed while
 * the app was closed still shows up. A new entry (never handled) starts with the current period.
 */
export function pendingPeriod(r: Pick<Recurring, "handledMonth"> & Partial<Pick<Recurring, "frequency">>, today: string): string {
  const freq = r.frequency ?? "monthly";
  if (freq === "weekly") {
    const current = isoWeekOf(today);
    if (!r.handledMonth || !WEEKLY_RE.test(r.handledMonth)) return current;
    const next = addWeeks(r.handledMonth, 1);
    const earliest = addWeeks(current, -1);
    return next < earliest ? earliest : next;
  }
  if (freq === "yearly") {
    const current = today.slice(0, 4);
    if (!r.handledMonth || !YEARLY_RE.test(r.handledMonth)) return current;
    const next = String(Number(r.handledMonth) + 1);
    const earliest = String(Number(current) - 1);
    return next < earliest ? earliest : next;
  }
  const month = today.slice(0, 7);
  if (!r.handledMonth || !MONTHLY_RE.test(r.handledMonth)) return month;
  const next = addMonths(r.handledMonth, 1);
  const earliest = addMonths(month, -1);
  return next < earliest ? earliest : next;
}

/** Backwards-compatible alias for pendingPeriod. */
export const pendingMonth = pendingPeriod;

/** Entries whose pending period's due date has come and that were neither posted nor skipped, excluding archived accounts. */
export function dueRecurring(db: Db, today: string): DueRecurring[] {
  const archivedIds = new Set(
    db.select({ id: accounts.id }).from(accounts).where(eq(accounts.archived, true)).all().map((a) => a.id),
  );
  return listRecurring(db)
    .filter((r) => !archivedIds.has(r.accountId) && (r.toAccountId == null || !archivedIds.has(r.toAccountId)))
    .map((r) => {
      const period = pendingPeriod(r, today);
      return { ...r, pendingPeriod: period, pendingMonth: period, dueOn: dueDate(r, period) };
    })
    .filter((r) => r.dueOn <= today);
}

/**
 * Posts (on its due date) or skips the entry for `period`, which must be the one on screen: a double tap, or a
 * stale page after the period was handled elsewhere, does nothing instead of handling the next period.
 */
export function handleRecurring(db: Db, id: number, period: string, today: string, action: "post" | "skip"): void {
  db.transaction((tx) => {
    const r = tx.select().from(recurring).where(eq(recurring.id, id)).get();
    if (!r) throw new DomainError("Transaksi rutin tidak ditemukan");
    if (pendingPeriod(r, today) !== period || dueDate(r, period) > today) return;
    if (action === "post") {
      createTransaction(tx as unknown as Db, {
        type: r.type,
        amount: r.amount,
        accountId: r.accountId,
        toAccountId: r.toAccountId,
        categoryId: r.categoryId,
        note: r.note,
        occurredOn: dueDate(r, period),
      });
    }
    tx.update(recurring).set({ handledMonth: period }).where(eq(recurring.id, id)).run();
  });
}

const WEEKDAY_NAMES = ["", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"] as const;
const SHORT_MONTH_NAMES = ["", "Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sep", "Okt", "Nov", "Des"] as const;

export const FREQUENCY_LABEL: Record<RecurringFrequency, string> = {
  monthly: "Bulanan",
  weekly: "Mingguan",
  yearly: "Tahunan",
};

export function recurringScheduleLabel(r: Pick<Recurring, "frequency" | "dayOfMonth" | "dayOfWeek" | "monthOfYear">): string {
  if (r.frequency === "weekly") return `Tiap ${WEEKDAY_NAMES[r.dayOfWeek ?? 1]}`;
  if (r.frequency === "yearly") return `Tiap ${r.dayOfMonth ?? 1} ${SHORT_MONTH_NAMES[r.monthOfYear ?? 1]}`;
  return `Tiap tgl ${r.dayOfMonth ?? 1}`;
}
