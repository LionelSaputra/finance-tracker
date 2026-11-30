"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { formId, formText, guarded, type ActionState } from "@/lib/action";
import { requireSession } from "@/lib/auth/session";
import { createCategoryRule, deleteCategoryRule } from "@/lib/data/rules";
import { getDb } from "@/lib/db";
import { importTransactions, MAX_CSV_BYTES, previewCsvImport, type CsvPreviewResult } from "@/lib/import-csv";
import { DomainError, type TxnInput } from "@/lib/validation";

export type PreviewActionResult =
  | { ok: true; preview: CsvPreviewResult; fileName: string }
  | { ok: false; error: string };

export type CommitActionResult =
  | { ok: true; imported: number }
  | { ok: false; error: string };

export async function previewCsvAction(fd: FormData): Promise<PreviewActionResult> {
  await requireSession();
  try {
    const accountId = formId(fd, "accountId");
    if (!accountId) return { ok: false, error: "Pilih akun tujuan terlebih dahulu" };

    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return { ok: false, error: "Pilih file CSV terlebih dahulu" };
    }
    if (file.size > MAX_CSV_BYTES) {
      return { ok: false, error: "Ukuran file maksimal 2 MB" };
    }

    const text = await file.text();
    const preview = previewCsvImport(getDb(), text, accountId);
    return { ok: true, preview, fileName: file.name };
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, error: e.message };
    throw e;
  }
}

export async function commitImportAction(fd: FormData): Promise<CommitActionResult> {
  await requireSession();
  try {
    const raw = formText(fd, "rows");
    if (!raw) return { ok: false, error: "Tidak ada data untuk diimpor" };

    let rows: TxnInput[];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return { ok: false, error: "Format data impor tidak valid" };
      rows = parsed;
    } catch {
      return { ok: false, error: "Format data impor tidak valid" };
    }

    if (rows.length === 0) {
      return { ok: false, error: "Pilih minimal satu transaksi untuk diimpor" };
    }

    const sanitized = rows.map((r) => {
      if (r && typeof r === "object") {
        const { externalId: _ignored, ...rest } = r as Record<string, unknown>;
        return rest as TxnInput;
      }
      return r;
    });
    const { imported } = importTransactions(getDb(), sanitized);
    revalidatePath("/", "layout");
    return { ok: true, imported };
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, error: e.message };
    if (e instanceof ZodError) return { ok: false, error: e.issues[0]?.message ?? "Data transaksi tidak valid" };
    throw e;
  }
}

export async function addRuleAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    const keyword = formText(fd, "keyword");
    const categoryId = formId(fd, "categoryId") ?? 0;
    createCategoryRule(getDb(), { keyword, categoryId });
    revalidatePath("/transaksi/impor");
  }, "Aturan ditambahkan");
}

export async function removeRuleAction(id: number, _prev: ActionState, _fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(() => {
    deleteCategoryRule(getDb(), id);
    revalidatePath("/transaksi/impor");
  }, "Aturan dihapus");
}
