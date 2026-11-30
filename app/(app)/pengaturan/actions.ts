"use server";

import { revalidatePath } from "next/cache";
import { formText, guarded, type ActionState } from "@/lib/action";
import { saveAiSettings } from "@/lib/ai";
import { requireSession } from "@/lib/auth/session";
import { archiveCategory, createCategory, updateCategory } from "@/lib/data/categories";
import { loadFinanceData, updateSettings } from "@/lib/data/load";
import { getDb } from "@/lib/db";
import { createRecurring, deleteRecurring, updateRecurring, type RecurringFrequency, type RecurringInput } from "@/lib/data/recurring";
import { formId } from "@/lib/action";
import { parseRupiah } from "@/lib/money";
import type { Category } from "@/lib/db/schema";
import { DomainError } from "@/lib/validation";

const group = (fd: FormData) => (formText(fd, "group") || null) as Category["group"];

export async function createCategoryAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    const kind = formText(fd, "kind") as Category["kind"];
    createCategory(getDb(), { name: formText(fd, "name"), kind, group: kind === "expense" ? group(fd) : null, monthlyBudget: null });
    revalidatePath("/pengaturan");
  }, "Kategori ditambahkan");
}

export async function updateCategoryAction(id: number, _prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    const c = loadFinanceData(getDb()).categories.find((x) => x.id === id);
    if (!c) throw new DomainError("Kategori tidak ditemukan");
    updateCategory(getDb(), id, { name: formText(fd, "name"), kind: c.kind, group: c.kind === "expense" ? group(fd) : null, monthlyBudget: c.monthlyBudget });
    revalidatePath("/pengaturan");
  });
}

export async function archiveCategoryAction(id: number, _prev: ActionState, _fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    archiveCategory(getDb(), id);
    revalidatePath("/pengaturan");
  }, "Kategori diarsip");
}

export async function settingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    updateSettings(getDb(), { emergencyMonths: Number(formText(fd, "emergencyMonths")) });
    revalidatePath("/pengaturan");
  });
}

export async function aiSettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    // Empty key field keeps the saved key.
    saveAiSettings(getDb(), { apiKey: formText(fd, "apiKey"), model: formText(fd, "model"), baseUrl: formText(fd, "baseUrl") });
    revalidatePath("/", "layout");
  }, "Pengaturan AI tersimpan");
}

export async function clearAiKeyAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    saveAiSettings(getDb(), { apiKey: null, model: formText(fd, "model") });
    revalidatePath("/", "layout");
  }, "API key dihapus");
}

function parseRecurringForm(fd: FormData): RecurringInput {
  const rawType = formText(fd, "type");
  const type = rawType === "income" || rawType === "transfer" ? rawType : "expense";
  const rawFreq = formText(fd, "frequency");
  const frequency: RecurringFrequency = rawFreq === "weekly" || rawFreq === "yearly" ? rawFreq : "monthly";
  return {
    type,
    amount: parseRupiah(formText(fd, "amount")) ?? NaN,
    accountId: formId(fd, "accountId") ?? NaN,
    toAccountId: type === "transfer" ? (formId(fd, "toAccountId") ?? NaN) : null,
    categoryId: type === "transfer" ? null : (formId(fd, "categoryId") ?? NaN),
    note: formText(fd, "note") || null,
    frequency,
    dayOfMonth: frequency === "weekly" ? null : Number(formText(fd, "dayOfMonth")),
    dayOfWeek: frequency === "weekly" ? Number(formText(fd, "dayOfWeek")) : null,
    monthOfYear: frequency === "yearly" ? Number(formText(fd, "monthOfYear")) : null,
  };
}

export async function createRecurringAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    createRecurring(getDb(), parseRecurringForm(fd));
    revalidatePath("/", "layout");
  }, "Transaksi rutin ditambahkan");
}

export async function updateRecurringAction(id: number, _prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    updateRecurring(getDb(), id, parseRecurringForm(fd));
    revalidatePath("/", "layout");
  });
}

export async function deleteRecurringAction(id: number, _prev: ActionState, _fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    deleteRecurring(getDb(), id);
    revalidatePath("/", "layout");
  }, "Dihapus");
}

