import { addMonths, monthOf, monthRange, monthsUntil, sameDayLastMonth } from "./dates";
import type { Account, BalanceAdjustment, Category, CategoryBudget, Settings, Transaction } from "./db/schema";

export type FinanceData = {
  accounts: Account[];
  categories: Category[];
  txns: Transaction[];
  settings: Pick<Settings, "id" | "emergencyMonths">;
  budgetHistory?: CategoryBudget[];
  adjustments?: BalanceAdjustment[];
};

export type BudgetStatus = "ok" | "warn" | "over";

export type CategoryLine = {
  id: number;
  name: string;
  kind: Category["kind"];
  group: Category["group"];
  current: number;
  previous: number;
  budget: number | null;
  status: BudgetStatus | null;
};

export type GoalLine = {
  accountId: number;
  name: string;
  target: number;
  balance: number;
  progressPct: number;
  neededPerMonth: number | null;
  targetDate: string | null;
};

export type SafeToTrade = {
  amount: number;
  freeCash: number;
  remainingBudget: number;
  emergencyTarget: number | null;
  emergencyCurrent: number;
  emergencyGap: number | null;
  reason: string | null;
};

export type PaceStatus = "aman" | "mepet" | "lewat";
export type PaceDay = { date: string; spent: number; ahead: boolean };
/** How the viewed month's spending compares with its allowance; null fields when there is nothing to judge against. */
export type MonthPace = {
  allowance: number | null;
  allowanceSource: "budget" | "average" | null;
  spent: number;
  remaining: number | null;
  daysLeft: number;
  perDay: number | null;
  status: PaceStatus | null;
  days: PaceDay[];
};

export type NetWorth = {
  total: number;
  byKind: Record<Account["kind"], number>;
};

export type MonthlyCashflow = {
  month: string;
  income: number;
  expense: number;
  net: number;
};

export type FinanceSnapshot = {
  month: string;
  income: number;
  expense: number;
  categories: CategoryLine[];
  split: { needsPct: number; wantsPct: number; savingsPct: number; otherPct: number } | null;
  avgMonthlyExpense: number | null;
  emergency: { months: number; target: number; current: number; gap: number; monthsCovered: number } | null;
  goals: GoalLine[];
  safeToTrade: SafeToTrade;
  tradingResult: number;
  pace: MonthPace;
  netWorth: NetWorth;
};

type Range = { start: string; end: string };

const inRange = (t: Transaction, r: Range) => t.occurredOn >= r.start && t.occurredOn <= r.end;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const pct = (part: number, whole: number) => Math.round((part / whole) * 100);

/** Balances including entries and reconciliation adjustments up to `asOf` (YYYY-MM-DD); all entries when omitted. */
export function accountBalances(data: FinanceData, asOf?: string): Map<number, number> {
  const balances = new Map(data.accounts.map((a) => [a.id, a.openingBalance]));
  const add = (id: number, delta: number) => balances.set(id, (balances.get(id) ?? 0) + delta);
  for (const t of data.txns) {
    if (asOf && t.occurredOn > asOf) continue;
    if (t.type === "income") add(t.accountId, t.amount);
    else if (t.type === "expense") add(t.accountId, -t.amount);
    else if (t.toAccountId != null) {
      add(t.accountId, -t.amount);
      add(t.toAccountId, t.amount);
    }
  }
  for (const adj of data.adjustments ?? []) {
    if (asOf && adj.occurredOn > asOf) continue;
    add(adj.accountId, adj.delta);
  }
  return balances;
}

/** Total balance of all active accounts broken down by kind; negative balances (e.g. credit cards) reduce net worth. */
export function computeNetWorth(data: FinanceData, asOf?: string): NetWorth {
  const balances = accountBalances(data, asOf);
  const byKind: Record<Account["kind"], number> = { spending: 0, savings: 0, emergency: 0, trading: 0 };
  for (const a of data.accounts) {
    if (!a.archived) byKind[a.kind] += balances.get(a.id) ?? 0;
  }
  return { total: byKind.spending + byKind.savings + byKind.emergency + byKind.trading, byKind };
}

export function budgetStatus(spent: number, budget: number): BudgetStatus {
  if (budget <= 0) return spent > 0 ? "over" : "ok";
  if (spent * 100 < budget * 80) return "ok";
  return spent < budget ? "warn" : "over";
}

export function computeSnapshot(data: FinanceData, month: string, today: string): FinanceSnapshot {
  const { accounts, categories, txns, settings } = data;
  const kindOf = new Map(accounts.map((a) => [a.id, a.kind]));
  const balances = accountBalances(data, today);
  const active = accounts.filter((a) => !a.archived);
  const balanceOfKind = (kind: Account["kind"]) => sum(active.filter((a) => a.kind === kind).map((a) => balances.get(a.id) ?? 0));

  // Income/expense outside trading accounts; trading-account flows are trading results.
  const flows = txns.filter((t) => t.type !== "transfer" && kindOf.get(t.accountId) !== "trading");
  const tradingFlows = txns.filter((t) => t.type !== "transfer" && kindOf.get(t.accountId) === "trading");
  const byCategory = (r: Range) => {
    const m = new Map<number, number>();
    for (const t of flows) if (t.categoryId != null && inRange(t, r)) m.set(t.categoryId, (m.get(t.categoryId) ?? 0) + t.amount);
    return m;
  };
  const totalOf = (type: "income" | "expense", r: Range, src = flows) => sum(src.filter((t) => t.type === type && inRange(t, r)).map((t) => t.amount));

  // Current month is compared with the same elapsed days of last month; past months compare whole months.
  const currentMonth = monthOf(today);
  const cur = monthRange(month);
  const prevMonth = addMonths(month, -1);
  const prev = month === currentMonth ? { start: `${prevMonth}-01`, end: sameDayLastMonth(today) } : monthRange(prevMonth);

  const curByCat = byCategory(cur);
  const prevByCat = byCategory(prev);
  const budgetOverrides = new Map<string, number | null>();
  for (const b of data.budgetHistory ?? []) budgetOverrides.set(`${b.categoryId}:${b.month}`, b.amount);
  const budgetOf = (c: Category, m: string): number | null => {
    const key = `${c.id}:${m}`;
    return budgetOverrides.has(key) ? budgetOverrides.get(key)! : c.monthlyBudget;
  };
  const lines: CategoryLine[] = categories
    .filter((c) => !c.archived || curByCat.has(c.id) || prevByCat.has(c.id))
    .map((c) => {
      const current = curByCat.get(c.id) ?? 0;
      const budget = budgetOf(c, month);
      return {
        id: c.id, name: c.name, kind: c.kind, group: c.group, current, previous: prevByCat.get(c.id) ?? 0, budget,
        status: c.kind === "expense" && budget != null ? budgetStatus(current, budget) : null,
      };
    });

  const income = totalOf("income", cur);
  const expense = totalOf("expense", cur);
  const groupTotal = (g: Category["group"]) => sum(lines.filter((l) => l.kind === "expense" && l.group === g).map((l) => l.current));
  const savedIntoKinds = new Set<Account["kind"]>(["savings", "emergency", "trading"]);
  const directSavedKinds = new Set<Account["kind"]>(["savings", "emergency"]);
  const directSaved = sum(
    flows
      .filter((t) => {
        if (t.type !== "income" || !inRange(t, cur)) return false;
        const k = kindOf.get(t.accountId);
        return k != null && directSavedKinds.has(k);
      })
      .map((t) => t.amount),
  );
  const netSaved =
    directSaved +
    sum(
      txns
        .filter((t) => t.type === "transfer" && t.toAccountId != null && inRange(t, cur))
        .map((t) => {
          const from = kindOf.get(t.accountId);
          const to = kindOf.get(t.toAccountId!);
          if (from === "spending" && to && savedIntoKinds.has(to)) return t.amount;
          if (to === "spending" && from && savedIntoKinds.has(from)) return -t.amount;
          return 0;
        }),
    );
  const split =
    income > 0
      ? { needsPct: pct(groupTotal("needs"), income), wantsPct: pct(groupTotal("wants"), income), savingsPct: pct(netSaved, income), otherPct: pct(groupTotal(null), income) }
      : null;

  // Average over the last 3 full months that have any spending; then budgets; else unknown.
  // A month only counts if tracking had already started on its first day, so a few recorded days never pass as a month.
  const trackingStart = txns.reduce<string | null>((min, t) => (min == null || t.occurredOn < min ? t.occurredOn : min), null);
  const pastTotals = [1, 2, 3]
    .map((n) => monthRange(addMonths(currentMonth, -n)))
    .filter((r) => trackingStart != null && r.start >= trackingStart)
    .map((r) => totalOf("expense", r))
    .filter((x) => x > 0);
  const currentBudgetTotal = sum(categories.filter((c) => !c.archived && c.kind === "expense").map((c) => budgetOf(c, currentMonth) ?? 0));
  const avgMonthlyExpense = pastTotals.length ? Math.round(sum(pastTotals) / pastTotals.length) : currentBudgetTotal > 0 ? currentBudgetTotal : null;

  const emergencyCurrent = balanceOfKind("emergency");
  const emergency =
    avgMonthlyExpense == null
      ? null
      : (() => {
          const target = settings.emergencyMonths * avgMonthlyExpense;
          return { months: settings.emergencyMonths, target, current: emergencyCurrent, gap: Math.max(0, target - emergencyCurrent), monthsCovered: emergencyCurrent / avgMonthlyExpense };
        })();

  const spentThisMonth = byCategory(monthRange(currentMonth));
  const budgetLeft = sum(
    categories
      .filter((c) => !c.archived && c.kind === "expense")
      .map((c) => {
        const b = budgetOf(c, currentMonth);
        return b == null ? 0 : Math.max(0, b - (spentThisMonth.get(c.id) ?? 0));
      }),
  );
  // Reserve the larger of unspent budgets and the unspent part of a usual month, so missing or partial budgets never free up living money.
  const usualLeft = avgMonthlyExpense == null ? 0 : Math.max(0, avgMonthlyExpense - totalOf("expense", monthRange(currentMonth)));
  const remainingBudget = Math.max(budgetLeft, usualLeft);
  const freeCash = balanceOfKind("spending");
  const safeToTrade: SafeToTrade = emergency
    ? {
        amount: Math.max(0, freeCash - remainingBudget - emergency.gap),
        freeCash, remainingBudget, emergencyTarget: emergency.target, emergencyCurrent, emergencyGap: emergency.gap, reason: null,
      }
    : { amount: 0, freeCash, remainingBudget, emergencyTarget: null, emergencyCurrent, emergencyGap: null, reason: "belum cukup data" };

  const goals: GoalLine[] = active
    .filter((a) => a.kind === "savings" && a.targetAmount != null && a.targetAmount > 0)
    .map((a) => {
      const balance = balances.get(a.id) ?? 0;
      const target = a.targetAmount!;
      return {
        accountId: a.id, name: a.name, target, balance, progressPct: pct(balance, target), targetDate: a.targetDate,
        neededPerMonth: a.targetDate ? Math.max(0, Math.ceil((target - balance) / monthsUntil(today, a.targetDate))) : null,
      };
    });

  // Allowance = the larger of total budgets and a usual month, the same caution the safe-to-trade reserve uses.
  const monthBudgetTotal = sum(categories.filter((c) => !c.archived && c.kind === "expense").map((c) => budgetOf(c, month) ?? 0));
  const usual = Math.max(monthBudgetTotal, avgMonthlyExpense ?? 0);
  const pace = monthPace(month, today, usual > 0 ? usual : null, monthBudgetTotal >= (avgMonthlyExpense ?? 0) ? "budget" : "average", flows);

  const byKind: Record<Account["kind"], number> = {
    spending: freeCash,
    savings: balanceOfKind("savings"),
    emergency: emergencyCurrent,
    trading: balanceOfKind("trading"),
  };
  const netWorth: NetWorth = {
    total: byKind.spending + byKind.savings + byKind.emergency + byKind.trading,
    byKind,
  };

  return {
    month, income, expense, categories: lines, split, avgMonthlyExpense, emergency, goals, safeToTrade, pace, netWorth,
    tradingResult: totalOf("income", cur, tradingFlows) - totalOf("expense", cur, tradingFlows),
  };
}

/** Mepet = spending runs more than 10 points of the allowance ahead of the share of the month gone by. */
const PACE_MARGIN = 0.1;

function monthPace(month: string, today: string, allowance: number | null, source: "budget" | "average", flows: Transaction[]): MonthPace {
  const { start, end } = monthRange(month);
  const length = Number(end.slice(8));
  const isPast = end < today;
  const isFuture = start > today;
  const lastDay = isPast ? length : isFuture ? 0 : Number(today.slice(8));
  const perDate = new Map<string, number>();
  for (const t of flows) if (t.type === "expense" && t.occurredOn >= start && t.occurredOn <= end) perDate.set(t.occurredOn, (perDate.get(t.occurredOn) ?? 0) + t.amount);

  let cumulative = 0;
  const days: PaceDay[] = [];
  for (let d = 1; d <= length; d++) {
    const date = `${month}-${String(d).padStart(2, "0")}`;
    const spent = perDate.get(date) ?? 0;
    cumulative += spent;
    const ahead = allowance != null && d <= lastDay && spent > 0 && cumulative > allowance * (d / length + PACE_MARGIN);
    days.push({ date, spent, ahead });
  }
  const spent = sum([...perDate.values()]);
  const daysLeft = isPast || isFuture ? 0 : length - lastDay + 1;
  if (allowance == null || isFuture) {
    return { allowance, allowanceSource: allowance == null ? null : source, spent, remaining: null, daysLeft, perDay: null, status: null, days };
  }
  const remaining = allowance - spent;
  const elapsed = lastDay / length;
  const status: PaceStatus = remaining < 0 ? "lewat" : spent > allowance * (elapsed + PACE_MARGIN) ? "mepet" : "aman";
  return {
    allowance, allowanceSource: source, spent, remaining, daysLeft, status, days,
    perDay: daysLeft > 0 ? Math.floor(Math.max(0, remaining) / daysLeft) : null,
  };
}

/** Non-trading spending per month for the `n` months ending at `endMonth`, oldest first. */
export function monthlySpending(data: FinanceData, endMonth: string, n = 6): { month: string; total: number }[] {
  const trading = new Set(data.accounts.filter((a) => a.kind === "trading").map((a) => a.id));
  const months = Array.from({ length: n }, (_, i) => addMonths(endMonth, i - n + 1));
  const totals = new Map(months.map((m) => [m, 0]));
  for (const t of data.txns) {
    const m = t.occurredOn.slice(0, 7);
    if (t.type === "expense" && !trading.has(t.accountId) && totals.has(m)) totals.set(m, totals.get(m)! + t.amount);
  }
  return months.map((month) => ({ month, total: totals.get(month)! }));
}

/** Non-trading income, expense, and net per month for the `n` months ending at `endMonth`, oldest first. */
export function monthlyCashflow(data: FinanceData, endMonth: string, n = 6): MonthlyCashflow[] {
  const trading = new Set(data.accounts.filter((a) => a.kind === "trading").map((a) => a.id));
  const months = Array.from({ length: n }, (_, i) => addMonths(endMonth, i - n + 1));
  const totals = new Map(months.map((m) => [m, { income: 0, expense: 0 }]));
  for (const t of data.txns) {
    if (t.type === "transfer" || trading.has(t.accountId)) continue;
    const bucket = totals.get(t.occurredOn.slice(0, 7));
    if (!bucket) continue;
    if (t.type === "income") bucket.income += t.amount;
    else if (t.type === "expense") bucket.expense += t.amount;
  }
  return months.map((month) => {
    const { income, expense } = totals.get(month)!;
    return { month, income, expense, net: income - expense };
  });
}
