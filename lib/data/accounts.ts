import { eq, or } from "drizzle-orm";
import { isValidDate, todayJakarta } from "../dates";
import type { Db } from "../db";
import { accounts, balanceAdjustments, recurring } from "../db/schema";
import { accountBalances } from "../finance";
import { MAX_AMOUNT } from "../money";
import { accountInputSchema, DomainError, type AccountInput } from "../validation";
import { loadFinanceData } from "./load";

const balanceOf = (db: Db, id: number, asOf?: string) => {
  const data = loadFinanceData(db);
  if (!data.accounts.some((a) => a.id === id)) throw new DomainError("Akun tidak ditemukan");
  return accountBalances(data, asOf).get(id) ?? 0;
};

export function createAccount(db: Db, input: AccountInput): number {
  const a = accountInputSchema.parse(input);
  return db.insert(accounts).values(a).returning({ id: accounts.id }).get().id;
}

export function updateAccount(db: Db, id: number, input: AccountInput): void {
  const a = accountInputSchema.parse(input);
  const res = db.update(accounts).set({ ...a, targetAmount: a.targetAmount ?? null, targetDate: a.targetDate ?? null }).where(eq(accounts.id, id)).run();
  if (res.changes === 0) throw new DomainError("Akun tidak ditemukan");
}

/** Records a dated reconciliation adjustment so the balance as of `occurredOn` matches reality without shifting past balances. */
export function adjustBalance(db: Db, id: number, actualBalance: number, note?: string | null, occurredOn: string = todayJakarta()): void {
  if (!Number.isInteger(actualBalance) || Math.abs(actualBalance) > MAX_AMOUNT) throw new DomainError("Saldo tidak valid");
  if (!isValidDate(occurredOn)) throw new DomainError("Tanggal tidak valid");
  const cleanNote = note?.trim() || null;
  if (cleanNote && cleanNote.length > 500) throw new DomainError("Catatan terlalu panjang");
  db.transaction((tx) => {
    const acc = tx.select().from(accounts).where(eq(accounts.id, id)).get();
    if (!acc) throw new DomainError("Akun tidak ditemukan");
    if (acc.archived) throw new DomainError("Akun sudah diarsip");
    const delta = actualBalance - balanceOf(tx as unknown as Db, id, occurredOn);
    tx.insert(balanceAdjustments).values({ accountId: id, occurredOn, delta, actualBalance, note: cleanNote }).run();
  });
}

export function archiveAccount(db: Db, id: number): void {
  db.transaction((tx) => {
    const data = loadFinanceData(tx as unknown as Db);
    if (!data.accounts.some((a) => a.id === id)) throw new DomainError("Akun tidak ditemukan");
    // Zero today and zero after future-dated entries, so nothing appears in a hidden account later.
    if ((accountBalances(data, todayJakarta()).get(id) ?? 0) !== 0 || (accountBalances(data).get(id) ?? 0) !== 0) {
      throw new DomainError("Saldo harus 0 sebelum akun diarsip");
    }
    const usedByRecurring = tx
      .select({ id: recurring.id })
      .from(recurring)
      .where(or(eq(recurring.accountId, id), eq(recurring.toAccountId, id)))
      .limit(1)
      .get();
    if (usedByRecurring) throw new DomainError("Akun masih dipakai di transaksi rutin");
    tx.update(accounts).set({ archived: true }).where(eq(accounts.id, id)).run();
  });
}
