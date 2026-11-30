import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { CsvImportForm } from "@/components/CsvImportForm";
import { inputClass } from "@/components/styles";
import { requireSession } from "@/lib/auth/session";
import { listCategoriesByUsage } from "@/lib/data/categories";
import { loadFinanceData } from "@/lib/data/load";
import { listCategoryRules } from "@/lib/data/rules";
import { lastUsedAccountId } from "@/lib/data/transactions";
import { getDb } from "@/lib/db";
import { addRuleAction, removeRuleAction } from "./actions";

export default async function ImporCsvPage() {
  await requireSession();
  const db = getDb();
  const accounts = loadFinanceData(db).accounts.filter((a) => !a.archived);
  const expenseCategories = listCategoriesByUsage(db, "expense");
  const incomeCategories = listCategoriesByUsage(db, "income");
  const rules = listCategoryRules(db);
  const defaultAccountId = lastUsedAccountId(db) ?? accounts[0]?.id ?? 0;

  return (
    <div className="mx-auto max-w-2xl space-y-8 py-5">
      <header className="space-y-2">
        <Link href="/transaksi" className="text-sm font-semibold text-ink-2 underline">
          ← Transaksi
        </Link>
        <h1 className="font-narrow text-3xl font-bold">Impor CSV</h1>
        <p className="text-sm text-ink-2">
          Unggah file ekspor Finance Tracker atau mutasi rekening bank (pemisah koma atau titik koma). Baris yang mirip
          dengan transaksi lama ditandai sebagai duplikat dan dilewati secara bawaan.
        </p>
      </header>

      {accounts.length === 0 ? (
        <p className="py-4 text-ink-2">
          Tambahkan akun dulu di{" "}
          <Link href="/akun" className="font-semibold text-ink underline">
            halaman Akun
          </Link>
          .
        </p>
      ) : (
        <CsvImportForm
          accounts={accounts}
          categories={{ expense: expenseCategories, income: incomeCategories }}
          defaultAccountId={defaultAccountId}
        />
      )}

      <section className="space-y-4 border-t-2 border-ink pt-5">
        <div className="space-y-1">
          <h2 className="font-narrow text-2xl font-bold">Aturan kategori otomatis</h2>
          <p className="text-sm text-ink-2">
            Jika catatan transaksi mengandung kata kunci di bawah (tidak peka huruf besar/kecil), kategori langsung
            diisi saat pratinjau CSV. Kata kunci lebih panjang diprioritaskan.
          </p>
        </div>

        <ActionForm action={addRuleAction} submitLabel="Tambah aturan" quiet className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">Kata kunci</span>
              <input
                name="keyword"
                required
                maxLength={80}
                placeholder="cth: gojek, indomaret, gaji"
                className={inputClass}
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">Kategori</span>
              <select name="categoryId" required className={inputClass}>
                <option value="">— Pilih kategori —</option>
                <optgroup label="Pengeluaran">
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Pemasukan">
                  {incomeCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              </select>
            </label>
          </div>
        </ActionForm>

        {rules.length === 0 ? (
          <p className="text-sm text-ink-3">Belum ada aturan otomatis.</p>
        ) : (
          <ul className="divide-y divide-rule border-y border-rule">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <span className="font-semibold text-ink">{r.keyword}</span>
                  <span className="mx-2 text-ink-3">→</span>
                  <span className="text-ink-2">
                    {r.categoryName}{" "}
                    <span className="text-xs text-ink-3">({r.categoryKind === "income" ? "Pemasukan" : "Pengeluaran"})</span>
                  </span>
                </div>
                <ActionForm
                  action={removeRuleAction.bind(null, r.id)}
                  submitLabel="Hapus"
                  pendingLabel="…"
                  danger
                  className="shrink-0"
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
