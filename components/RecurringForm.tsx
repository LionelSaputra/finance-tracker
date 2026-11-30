"use client";

import { useState } from "react";
import { createRecurringAction, updateRecurringAction } from "@/app/(app)/pengaturan/actions";
import type { RecurringFrequency, RecurringRow } from "@/lib/data/recurring";
import type { Account, Category } from "@/lib/db/schema";
import { ActionForm } from "./ActionForm";
import { AmountInput } from "./AmountInput";
import { inputClass } from "./styles";

type Props = {
  accounts: Pick<Account, "id" | "name">[];
  categories: Pick<Category, "id" | "name" | "kind">[];
  initial?: RecurringRow;
};

const TYPES = [
  ["expense", "Keluar"],
  ["income", "Masuk"],
  ["transfer", "Transfer"],
] as const;

const FREQUENCIES: readonly [RecurringFrequency, string][] = [
  ["monthly", "Bulanan"],
  ["weekly", "Mingguan"],
  ["yearly", "Tahunan"],
];

const WEEKDAYS = ["Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu", "Minggu"] as const;
const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"] as const;

export function RecurringForm({ accounts, categories, initial }: Props) {
  const [type, setType] = useState<"expense" | "income" | "transfer">(initial?.type ?? "expense");
  const [frequency, setFrequency] = useState<RecurringFrequency>(initial?.frequency ?? "monthly");
  const action = initial ? updateRecurringAction.bind(null, initial.id) : createRecurringAction;
  const defaultToAccount = initial?.toAccountId ?? accounts[1]?.id ?? accounts[0]?.id;

  return (
    <ActionForm action={action} submitLabel={initial ? "Simpan" : "Tambah transaksi rutin"} className="space-y-3">
      <fieldset className="grid grid-cols-3 border-[1.5px] border-ink">
        <legend className="sr-only">Tipe</legend>
        {TYPES.map(([t, label]) => (
          <label
            key={t}
            className={`cursor-pointer py-2 text-center text-sm font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-marker ${type === t ? "bg-ink text-paper" : "text-ink-2"}`}
          >
            <input type="radio" name="type" value={t} checked={type === t} onChange={() => setType(t)} className="sr-only" />
            {label}
          </label>
        ))}
      </fieldset>

      <fieldset className="grid grid-cols-3 border-[1.5px] border-ink">
        <legend className="sr-only">Frekuensi</legend>
        {FREQUENCIES.map(([f, label]) => (
          <label
            key={f}
            className={`cursor-pointer py-1.5 text-center text-xs font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-marker ${frequency === f ? "bg-ink text-paper" : "text-ink-2"}`}
          >
            <input type="radio" name="frequency" value={f} checked={frequency === f} onChange={() => setFrequency(f)} className="sr-only" />
            {label}
          </label>
        ))}
      </fieldset>

      <div className={frequency === "yearly" ? "space-y-2" : "grid grid-cols-[1fr_7.5rem] gap-2"}>
        <label className="block text-sm text-ink-2">
          Nominal
          <AmountInput defaultValue={initial?.amount} className={`${inputClass} mt-1`} />
        </label>
        {frequency === "monthly" && (
          <label className="block text-sm text-ink-2">
            Tiap tanggal
            <input name="dayOfMonth" type="number" min={1} max={31} required defaultValue={initial?.dayOfMonth ?? 1} className={`${inputClass} mt-1`} />
          </label>
        )}
        {frequency === "weekly" && (
          <label className="block text-sm text-ink-2">
            Tiap hari
            <select name="dayOfWeek" required defaultValue={initial?.dayOfWeek ?? 1} className={`${inputClass} mt-1`}>
              {WEEKDAYS.map((day, idx) => (
                <option key={day} value={idx + 1}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        )}
        {frequency === "yearly" && (
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <label className="block text-sm text-ink-2">
              Bulan
              <select name="monthOfYear" required defaultValue={initial?.monthOfYear ?? 1} className={`${inputClass} mt-1`}>
                {MONTHS.map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm text-ink-2">
              Tanggal
              <input name="dayOfMonth" type="number" min={1} max={31} required defaultValue={initial?.dayOfMonth ?? 1} className={`${inputClass} mt-1`} />
            </label>
          </div>
        )}
      </div>

      {type === "transfer" ? (
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm text-ink-2">
            Dari akun
            <select name="accountId" required defaultValue={initial?.accountId ?? accounts[0]?.id} className={`${inputClass} mt-1`}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm text-ink-2">
            Ke akun
            <select name="toAccountId" required defaultValue={defaultToAccount} className={`${inputClass} mt-1`}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-sm text-ink-2">
            Kategori
            <select key={type} name="categoryId" required defaultValue={initial?.type === type ? (initial.categoryId ?? undefined) : undefined} className={`${inputClass} mt-1`}>
              {categories
                .filter((c) => c.kind === type)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="block text-sm text-ink-2">
            Akun
            <select name="accountId" required defaultValue={initial?.accountId ?? accounts[0]?.id} className={`${inputClass} mt-1`}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      <input
        name="note"
        maxLength={500}
        defaultValue={initial?.note ?? ""}
        placeholder={type === "transfer" ? "Catatan, mis. Nabung rutin (opsional)" : "Nama, mis. Netflix atau Gaji (opsional)"}
        className={inputClass}
        aria-label="Catatan"
      />
      {!initial && (
        <p className="text-xs text-ink-3">
          {frequency === "weekly"
            ? "Setiap hari tersebut tiap minggu, transaksi ini muncul di Beranda untuk dicatat sekali ketuk."
            : frequency === "yearly"
              ? "Setiap tanggal tersebut tiap tahun, transaksi ini muncul di Beranda untuk dicatat sekali ketuk."
              : "Mulai tanggalnya tiap bulan, transaksi ini muncul di Beranda untuk dicatat sekali ketuk. Tanggal 31 jadi akhir bulan di bulan yang lebih pendek."}
        </p>
      )}
    </ActionForm>
  );
}
