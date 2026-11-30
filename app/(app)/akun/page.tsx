import { ActionForm } from "@/components/ActionForm";
import { inputClass } from "@/components/styles";
import { requireSession } from "@/lib/auth/session";
import { loadFinanceData } from "@/lib/data/load";
import { todayJakarta } from "@/lib/dates";
import { getDb } from "@/lib/db";
import type { Account, BalanceAdjustment } from "@/lib/db/schema";
import { accountBalances, computeNetWorth } from "@/lib/finance";
import { ACCOUNT_KIND_LABEL, dateLabel } from "@/lib/labels";
import { formatIDR } from "@/lib/money";
import { adjustBalanceAction, archiveAccountAction, createAccountAction, updateAccountAction } from "./actions";

const KINDS = Object.keys(ACCOUNT_KIND_LABEL) as Account["kind"][];
const plain = new Intl.NumberFormat("id-ID");

function KindSelect({ value }: { value?: Account["kind"] }) {
  return (
    <select name="kind" defaultValue={value ?? "spending"} className={inputClass} aria-label="Jenis akun">
      {KINDS.map((k) => (
        <option key={k} value={k}>
          {ACCOUNT_KIND_LABEL[k]}
        </option>
      ))}
    </select>
  );
}

function TargetFields({ a }: { a?: Account }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <input name="targetAmount" inputMode="numeric" placeholder="Target (opsional)" defaultValue={a?.targetAmount ? plain.format(a.targetAmount) : ""} className={inputClass} aria-label="Target" />
      <input name="targetDate" type="date" defaultValue={a?.targetDate ?? ""} className={inputClass} aria-label="Tanggal target" />
    </div>
  );
}

export default async function AkunPage() {
  await requireSession();
  const data = loadFinanceData(getDb());
  const today = todayJakarta();
  const balances = accountBalances(data, today);
  const netWorth = computeNetWorth(data, today);
  const active = data.accounts.filter((a) => !a.archived);
  const adjustmentsByAccount = new Map<number, BalanceAdjustment[]>();
  for (const adj of [...(data.adjustments ?? [])].sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.id - a.id)) {
    adjustmentsByAccount.set(adj.accountId, [...(adjustmentsByAccount.get(adj.accountId) ?? []), adj]);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-7 py-5">
      <h1 className="font-narrow text-3xl font-bold">Akun</h1>
      {active.length === 0 && <p className="text-ink-2">Belum ada akun. Tambahkan rekening, e-wallet, atau dompet tunai di bawah, beserta saldonya sekarang.</p>}

      {active.length > 0 && (
        <section aria-labelledby="kekayaan-h" className="border-y-2 border-ink py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="kekayaan-h" className="text-sm font-semibold text-ink-2">
              Kekayaan bersih
            </h2>
            <p className={`font-narrow text-3xl font-bold leading-none ${netWorth.total < 0 ? "text-merah" : ""}`}>
              {formatIDR(netWorth.total)}
            </p>
          </div>
          <dl className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 border-t border-rule pt-2 text-xs text-ink-2">
            {KINDS.filter((k) => active.some((a) => a.kind === k)).map((kind) => (
              <div key={kind} className="flex items-baseline gap-1.5">
                <dt className="text-ink-3">{ACCOUNT_KIND_LABEL[kind]}</dt>
                <dd className={`font-narrow text-sm font-bold ${netWorth.byKind[kind] < 0 ? "text-merah" : "text-ink"}`}>
                  {formatIDR(netWorth.byKind[kind])}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {KINDS.map((kind) => {
        const list = active.filter((a) => a.kind === kind);
        if (!list.length) return null;
        const total = list.reduce((s, a) => s + (balances.get(a.id) ?? 0), 0);
        return (
          <section key={kind}>
            <h2 className="flex items-baseline justify-between border-b-2 border-ink pb-1 font-narrow text-xl font-bold">
              <span>{ACCOUNT_KIND_LABEL[kind]}</span>
              <span>{formatIDR(total)}</span>
            </h2>
            <div className="divide-y divide-rule">
            {list.map((a) => {
              const balance = balances.get(a.id) ?? 0;
              const accAdjustments = adjustmentsByAccount.get(a.id) ?? [];
              return (
                <details key={a.id} className="group py-3">
                  <summary className="flex cursor-pointer list-none items-baseline justify-between gap-2">
                    <span className="font-medium underline-offset-4 group-open:underline">{a.name}</span>
                    <span className={`font-narrow text-lg font-bold ${balance < 0 ? "text-merah" : ""}`}>{formatIDR(balance)}</span>
                  </summary>
                  {a.targetAmount ? (
                    <p className="mt-1 text-sm text-ink-2">
                      Target {formatIDR(a.targetAmount)}
                      {a.targetDate ? ` · sampai ${dateLabel(a.targetDate)}` : ""}
                    </p>
                  ) : null}
                  <div className="mt-3 space-y-5 border-t border-rule pt-4">
                    <ActionForm action={updateAccountAction.bind(null, a.id)} submitLabel="Simpan">
                      <input name="name" defaultValue={a.name} required maxLength={50} className={inputClass} aria-label="Nama akun" />
                      <KindSelect value={a.kind} />
                      <TargetFields a={a} />
                    </ActionForm>
                    <ActionForm action={adjustBalanceAction.bind(null, a.id)} submitLabel="Sesuaikan saldo" quiet>
                      <label className="block text-sm text-ink-2" htmlFor={`actual-${a.id}`}>
                        Saldo nyata sekarang
                      </label>
                      <input id={`actual-${a.id}`} name="actual" defaultValue={plain.format(balance)} required className={inputClass} />
                      <input name="note" maxLength={500} placeholder="Catatan penyesuaian (opsional)" className={inputClass} aria-label={`Catatan penyesuaian ${a.name}`} />
                    </ActionForm>
                    {accAdjustments.length > 0 && (
                      <details className="border-t border-rule pt-3">
                        <summary className="cursor-pointer text-sm font-medium text-ink-2 hover:text-ink">
                          Riwayat penyesuaian ({accAdjustments.length})
                        </summary>
                        <ul className="mt-2 divide-y divide-rule text-sm">
                          {accAdjustments.map((adj) => (
                            <li key={adj.id} className="flex items-baseline justify-between gap-3 py-2">
                              <div className="min-w-0">
                                <span className="text-ink-2">{dateLabel(adj.occurredOn)}</span>
                                {adj.note && <p className="truncate text-xs text-ink-3">{adj.note}</p>}
                              </div>
                              <div className="shrink-0 text-right">
                                <span className={`font-narrow font-bold ${adj.delta > 0 ? "text-aman" : adj.delta < 0 ? "text-merah" : "text-ink-3"}`}>
                                  {adj.delta > 0 ? "+" : adj.delta < 0 ? "−" : ""}
                                  {formatIDR(Math.abs(adj.delta))}
                                </span>
                                <span className="block text-xs text-ink-3">→ {formatIDR(adj.actualBalance)}</span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                    <ActionForm action={archiveAccountAction.bind(null, a.id)} submitLabel="Arsipkan akun" danger confirm={`Arsipkan ${a.name}?`} />
                  </div>
                </details>
              );
            })}
            </div>
          </section>
        );
      })}

      <section>
        <h2 className="mb-3 border-b-2 border-ink pb-1 font-narrow text-xl font-bold">Tambah akun</h2>
        <ActionForm action={createAccountAction} submitLabel="Tambah akun">
          <input name="name" placeholder="Nama, mis. BCA atau GoPay" required maxLength={50} className={inputClass} aria-label="Nama akun" />
          <KindSelect />
          <input name="openingBalance" placeholder="Saldo sekarang, mis. 1.500.000" className={inputClass} aria-label="Saldo sekarang" />
          <TargetFields />
          <p className="text-xs text-ink-3">Saldo sekarang = saldo sebelum transaksi pertama yang kamu catat. Kartu kredit boleh minus.</p>
        </ActionForm>
      </section>
    </div>
  );
}
