import Link from "next/link";
import type { MonthlyCashflow } from "@/lib/finance";
import { monthLabel as monthLong, shortIDR, shortMonthLabel as monthShort } from "@/lib/labels";
import { formatIDR } from "@/lib/money";

const netShort = (n: number) => (n === 0 ? "0" : `${n > 0 ? "+" : "−"}${shortIDR(Math.abs(n))}`);
const netSignedIDR = (n: number) => (n === 0 ? formatIDR(0) : `${n > 0 ? "+" : "−"}${formatIDR(Math.abs(n))}`);

/** Six months of cash flow (Masuk, Keluar, Sisa) as paired bars; the viewed month is full ink/aman, others recede. */
export function CashFlowTrend({ months, viewed, current }: { months: MonthlyCashflow[]; viewed: string; current: string }) {
  const max = Math.max(1, ...months.flatMap((m) => [m.income, m.expense]));
  const viewedRow = months.find((m) => m.month === viewed);
  return (
    <section aria-labelledby="tren-h">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="tren-h" className="font-narrow text-xl font-bold">
          Arus kas 6 bulan
        </h2>
        <div aria-hidden className="flex items-center gap-3 text-xs text-ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-[2px] bg-aman" />
            Masuk
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-[2px] bg-ink" />
            Keluar
          </span>
        </div>
      </div>

      <ol className="mt-2 grid h-40 grid-cols-6 items-end gap-2 border-b border-ink">
        {months.map(({ month, income, expense, net }, i) => {
          const isViewed = month === viewed;
          const label = `${monthLong(month)}: Masuk ${formatIDR(income)}, Keluar ${formatIDR(expense)}, Sisa ${netSignedIDR(net)}${month === current ? " (s.d. hari ini)" : ""}`;
          return (
            <li key={month} className="h-full">
              <Link
                href={month === current ? "/" : `/?bulan=${month}`}
                aria-label={label}
                title={label}
                aria-current={isViewed ? "page" : undefined}
                className="group flex h-full items-end gap-1 px-0.5"
              >
                <span
                  aria-hidden
                  className={`anim-grow-y block flex-1 rounded-t-[3px] transition-colors ${isViewed ? "bg-aman" : "bg-aman/45 group-hover:bg-aman/80"}`}
                  style={{ height: `${Math.max(income ? 3 : 0, (income / max) * 100)}%`, animationDelay: `${i * 40}ms` }}
                />
                <span
                  aria-hidden
                  className={`anim-grow-y block flex-1 rounded-t-[3px] transition-colors ${isViewed ? "bg-ink" : "bg-ink-3/45 group-hover:bg-ink-3"}`}
                  style={{ height: `${Math.max(expense ? 3 : 0, (expense / max) * 100)}%`, animationDelay: `${i * 40 + 20}ms` }}
                />
              </Link>
            </li>
          );
        })}
      </ol>

      <ol aria-hidden className="mt-1 grid grid-cols-6 gap-2 text-center text-xs text-ink-3">
        {months.map(({ month, income, expense, net }) => {
          const hasActivity = income > 0 || expense > 0;
          const netTone = !hasActivity || net === 0 ? "text-ink-3" : net > 0 ? "text-aman" : "text-merah";
          return (
            <li key={month} className="min-w-0">
              <span className={`block ${month === viewed ? "font-semibold text-ink" : ""}`}>{monthShort(month)}</span>
              <span className={`block truncate font-narrow text-[11px] font-bold ${netTone}`}>{hasActivity ? netShort(net) : "—"}</span>
              {month === current && <span className="block text-[10px] leading-tight">s.d. kini</span>}
            </li>
          );
        })}
      </ol>

      {viewedRow && (
        <p className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-rule pt-2 text-xs text-ink-2">
          <span>
            {monthLong(viewedRow.month)}: Masuk <b className="text-ink">{formatIDR(viewedRow.income)}</b> · Keluar{" "}
            <b className="text-ink">{formatIDR(viewedRow.expense)}</b>
          </span>
          <span>
            Sisa{" "}
            <b className={`font-narrow text-sm font-bold ${viewedRow.net < 0 ? "text-merah" : viewedRow.net > 0 ? "text-aman" : "text-ink"}`}>
              {netSignedIDR(viewedRow.net)}
            </b>
          </span>
        </p>
      )}
    </section>
  );
}
