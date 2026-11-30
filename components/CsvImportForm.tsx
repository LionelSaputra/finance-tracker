"use client";

import Link from "next/link";
import { useState, useTransition, type FormEvent } from "react";
import { commitImportAction, previewCsvAction } from "@/app/(app)/transaksi/impor/actions";
import type { Account, Category, Transaction } from "@/lib/db/schema";
import { MAX_CSV_BYTES, type CsvPreviewResult, type CsvPreviewRow } from "@/lib/import-csv";
import { formatIDR } from "@/lib/money";
import { inputClass, outlineButton, primaryButton } from "./styles";

type Props = {
  accounts: Account[];
  categories: { expense: Category[]; income: Category[] };
  defaultAccountId: number;
};

type EditableRow = CsvPreviewRow & {
  selected: boolean;
};

export function CsvImportForm({ accounts, categories, defaultAccountId }: Props) {
  const [accountId, setAccountId] = useState(defaultAccountId);
  const [preview, setPreview] = useState<CsvPreviewResult | null>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<EditableRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [importedCount, setImportedCount] = useState<number | null>(null);
  const [previewPending, startPreview] = useTransition();
  const [commitPending, startCommit] = useTransition();

  const onPreview = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setImportedCount(null);
    const fd = new FormData(e.currentTarget);
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Pilih file CSV terlebih dahulu");
      return;
    }
    if (file.size > MAX_CSV_BYTES) {
      setError("Ukuran file maksimal 2 MB");
      return;
    }

    startPreview(async () => {
      const res = await previewCsvAction(fd);
      if (!res.ok) {
        setError(res.error);
        setPreview(null);
        setRows([]);
        return;
      }
      setFileName(res.fileName);
      setPreview(res.preview);
      // Duplicates are unchecked by default so the user can review and skip them safely.
      setRows(res.preview.rows.map((r) => ({ ...r, selected: !r.isDuplicate })));
    });
  };

  const updateRow = (index: number, patch: Partial<EditableRow>) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const toggleType = (index: number) => {
    setRows((prev) =>
      prev.map((r, i) => {
        if (i !== index || r.type === "transfer") return r;
        const nextType: Transaction["type"] = r.type === "expense" ? "income" : "expense";
        return { ...r, type: nextType, categoryId: null, autoCategorized: false, matchedRuleKeyword: null };
      }),
    );
  };

  const selectMode = (mode: "all" | "non-dup" | "none") => {
    setRows((prev) =>
      prev.map((r) => ({
        ...r,
        selected: mode === "all" ? true : mode === "non-dup" ? !r.isDuplicate : false,
      })),
    );
  };

  const selectedRows = rows.filter((r) => r.selected);
  const duplicateCount = rows.filter((r) => r.isDuplicate).length;
  const missingCategoryCount = selectedRows.filter(
    (r) => (r.type !== "transfer" && r.categoryId == null) || (r.type === "transfer" && (r.toAccountId == null || r.toAccountId === r.accountId)),
  ).length;

  const onCommit = () => {
    setError(null);
    if (selectedRows.length === 0) {
      setError("Pilih minimal satu transaksi untuk diimpor");
      return;
    }
    if (missingCategoryCount > 0) {
      setError(`Masih ada ${missingCategoryCount} baris terpilih yang belum memiliki kategori atau akun tujuan`);
      return;
    }

    const payload = selectedRows.map((r) => ({
      occurredOn: r.occurredOn,
      type: r.type,
      amount: r.amount,
      accountId: r.accountId,
      toAccountId: r.type === "transfer" ? r.toAccountId : null,
      categoryId: r.type === "transfer" ? null : r.categoryId,
      note: r.note,
    }));

    const fd = new FormData();
    fd.set("rows", JSON.stringify(payload));

    startCommit(async () => {
      const res = await commitImportAction(fd);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setImportedCount(res.imported);
      setPreview(null);
      setRows([]);
    });
  };

  const accNameById = new Map(accounts.map((a) => [a.id, a.name]));

  return (
    <div className="space-y-6">
      <form onSubmit={onPreview} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">Akun tujuan</span>
            <select
              name="accountId"
              value={accountId}
              onChange={(e) => setAccountId(Number(e.target.value))}
              className={inputClass}
              required
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold uppercase tracking-wide text-ink-3">File CSV (maks. 2 MB)</span>
            <input
              type="file"
              name="file"
              accept=".csv,text/csv"
              required
              className={`${inputClass} file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-semibold file:text-ink`}
            />
          </label>
        </div>

        <button type="submit" disabled={previewPending} className={outlineButton}>
          {previewPending ? "Membaca CSV…" : "Pratinjau CSV"}
        </button>
      </form>

      {error ? (
        <p role="alert" className="border-l-2 border-merah pl-3 text-sm text-merah">
          {error}
        </p>
      ) : null}

      {importedCount != null ? (
        <div role="status" className="border-l-2 border-aman pl-3 text-sm">
          <p className="font-semibold text-aman">{importedCount} transaksi berhasil diimpor.</p>
          <Link href="/transaksi" className="mt-1 inline-block font-semibold text-ink underline">
            Lihat daftar transaksi →
          </Link>
        </div>
      ) : null}

      {preview ? (
        <section className="space-y-4 border-t-2 border-ink pt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="font-narrow text-2xl font-bold">Pratinjau · {fileName}</h2>
              <p className="text-sm text-ink-2">
                Format: <b className="text-ink">{preview.format === "finance-tracker" ? "Finance Tracker" : "Mutasi Bank"}</b> (pemisah{" "}
                <code className="font-mono">{preview.delimiter}</code>) · {rows.length} baris terbaca
                {duplicateCount > 0 ? (
                  <>
                    {" "}
                    · <span className="font-semibold text-mepet">{duplicateCount} kemungkinan duplikat</span>
                  </>
                ) : null}
                {preview.skipped.length > 0 ? ` · ${preview.skipped.length} baris dilewati` : ""}
              </p>
            </div>
            <div className="flex flex-wrap gap-3 text-xs font-semibold">
              <button type="button" onClick={() => selectMode("all")} className="underline">
                Pilih semua
              </button>
              {duplicateCount > 0 ? (
                <button type="button" onClick={() => selectMode("non-dup")} className="underline">
                  Lewati duplikat
                </button>
              ) : null}
              <button type="button" onClick={() => selectMode("none")} className="underline">
                Kosongkan
              </button>
            </div>
          </div>

          {preview.skipped.length > 0 ? (
            <details className="text-xs text-ink-2">
              <summary className="cursor-pointer font-semibold text-ink">
                Lihat {preview.skipped.length} baris yang dilewati
              </summary>
              <ul className="mt-2 space-y-1 border-l border-rule pl-3">
                {preview.skipped.slice(0, 30).map((s) => (
                  <li key={`${s.line}-${s.reason}`}>
                    Baris {s.line}: {s.reason}
                  </li>
                ))}
                {preview.skipped.length > 30 ? <li>…dan {preview.skipped.length - 30} baris lainnya</li> : null}
              </ul>
            </details>
          ) : null}

          {rows.length === 0 ? (
            <p className="py-4 text-sm text-ink-2">Tidak ada transaksi valid yang terbaca dari file ini.</p>
          ) : (
            <>
              <ul className="divide-y divide-rule border-y border-rule">
                {rows.map((r, i) => {
                  const catOptions = r.type === "income" ? categories.income : categories.expense;
                  const needsFix =
                    r.selected &&
                    ((r.type !== "transfer" && r.categoryId == null) ||
                      (r.type === "transfer" && (r.toAccountId == null || r.toAccountId === r.accountId)));

                  return (
                    <li key={`${r.line}-${i}`} className={`py-3 ${r.selected ? "" : "opacity-55"}`}>
                      <div className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          checked={r.selected}
                          onChange={(e) => updateRow(i, { selected: e.target.checked })}
                          aria-label={`Pilih baris ${r.line}`}
                          className="mt-1 h-4 w-4 shrink-0"
                        />
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono text-xs text-ink-3">{r.occurredOn}</span>
                              {r.accountId !== accountId ? (
                                <span className="ml-2 text-xs text-ink-3">({accNameById.get(r.accountId) ?? "?"})</span>
                              ) : null}
                              {r.isDuplicate ? (
                                <span className="ml-2 border border-mepet px-1.5 py-0.5 text-[11px] font-semibold uppercase text-mepet">
                                  Duplikat
                                </span>
                              ) : null}
                              {r.autoCategorized ? (
                                <span
                                  className="ml-2 border border-rule px-1.5 py-0.5 text-[11px] font-semibold text-ink-2"
                                  title={r.matchedRuleKeyword ? `Cocok aturan "${r.matchedRuleKeyword}"` : undefined}
                                >
                                  Otomatis
                                </span>
                              ) : null}
                              <p className="truncate text-sm text-ink">{r.note || <span className="text-ink-3">(tanpa catatan)</span>}</p>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {r.type !== "transfer" ? (
                                <button
                                  type="button"
                                  onClick={() => toggleType(i)}
                                  title="Klik untuk tukar pengeluaran/pemasukan"
                                  className="border border-rule px-1.5 py-0.5 text-xs font-semibold text-ink-2 hover:border-ink"
                                >
                                  {r.type === "income" ? "Masuk" : "Keluar"}
                                </button>
                              ) : (
                                <span className="border border-rule px-1.5 py-0.5 text-xs text-ink-3">Transfer</span>
                              )}
                              <span
                                className={`font-narrow text-lg font-bold ${
                                  r.type === "income" ? "text-aman" : r.type === "transfer" ? "text-ink-3" : ""
                                }`}
                              >
                                {r.type === "expense" ? "−" : r.type === "income" ? "+" : ""}
                                {formatIDR(r.amount)}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {r.type === "transfer" ? (
                              <select
                                value={r.toAccountId ?? ""}
                                onChange={(e) => updateRow(i, { toAccountId: Number(e.target.value) || null })}
                                aria-label={`Akun tujuan baris ${r.line}`}
                                className={`${inputClass} max-w-xs py-1.5 text-sm ${needsFix ? "border-merah" : ""}`}
                              >
                                <option value="">— Pilih akun tujuan —</option>
                                {accounts
                                  .filter((a) => a.id !== r.accountId)
                                  .map((a) => (
                                    <option key={a.id} value={a.id}>
                                      → {a.name}
                                    </option>
                                  ))}
                              </select>
                            ) : (
                              <select
                                value={r.categoryId ?? ""}
                                onChange={(e) =>
                                  updateRow(i, {
                                    categoryId: Number(e.target.value) || null,
                                    autoCategorized: false,
                                    matchedRuleKeyword: null,
                                  })
                                }
                                aria-label={`Kategori baris ${r.line}`}
                                className={`${inputClass} max-w-xs py-1.5 text-sm ${needsFix ? "border-merah" : ""}`}
                              >
                                <option value="">— Pilih kategori —</option>
                                {catOptions.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </select>
                            )}
                            {needsFix ? <span className="text-xs text-merah">Wajib diisi</span> : null}
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <p className="text-sm text-ink-2">
                  <b className="text-ink">{selectedRows.length}</b> dari {rows.length} baris akan diimpor
                  {missingCategoryCount > 0 ? (
                    <span className="ml-1 text-merah">({missingCategoryCount} belum lengkap)</span>
                  ) : null}
                </p>
                <button
                  type="button"
                  onClick={onCommit}
                  disabled={commitPending || selectedRows.length === 0}
                  className={primaryButton}
                >
                  {commitPending ? "Mengimpor…" : `Impor ${selectedRows.length} transaksi`}
                </button>
              </div>
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
