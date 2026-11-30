import { eq } from "drizzle-orm";
import { ZodError } from "zod";
import { listCategoryRules, matchCategoryRule } from "./data/rules";
import { isValidDate } from "./dates";
import type { Db } from "./db";
import { accounts, categories, transactions, type Transaction } from "./db/schema";
import { MAX_AMOUNT } from "./money";
import { DomainError, txnInputSchema, type TxnInput } from "./validation";

export const MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB

export type CsvFormat = "finance-tracker" | "bank";

export type CsvPreviewRow = {
  line: number;
  occurredOn: string;
  type: Transaction["type"];
  amount: number;
  accountId: number;
  toAccountId: number | null;
  categoryId: number | null;
  note: string | null;
  isDuplicate: boolean;
  duplicateOfId: number | null;
  autoCategorized: boolean;
  matchedRuleKeyword: string | null;
};

export type CsvSkippedRow = {
  line: number;
  reason: string;
};

export type CsvPreviewResult = {
  format: CsvFormat;
  delimiter: "," | ";";
  rows: CsvPreviewRow[];
  skipped: CsvSkippedRow[];
};

/** Detects delimiter (comma vs semicolon) from the first non-empty line outside quotes. */
function detectDelimiter(text: string): "," | ";" {
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === "\n" || ch === "\r") {
        if (commas > 0 || semis > 0) break;
      } else if (ch === ",") {
        commas++;
      } else if (ch === ";") {
        semis++;
      }
    }
  }
  return semis > commas ? ";" : ",";
}

/**
 * Pure RFC-4180 CSV parser supporting UTF-8 BOM, comma or semicolon delimiters,
 * quoted fields, escaped quotes (""), and embedded newlines.
 */
export function parseCsv(rawText: string, explicitDelimiter?: "," | ";"): { delimiter: "," | ";"; rows: string[][] } {
  const text = rawText.replace(/^\uFEFF/, "");
  const delimiter = explicitDelimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  // Drop trailing completely empty rows (e.g. from final newline).
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c.trim() === "")) {
    rows.pop();
  }

  return { delimiter, rows };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Parses common Indonesian and ISO date strings into YYYY-MM-DD:
 * YYYY-MM-DD, YYYY/MM/DD, DD/MM/YYYY, DD-MM-YYYY, DD/MM/YY, DD-MM-YY
 * (with optional trailing time like "14:30:00").
 */
export function parseImportDate(raw: string): string | null {
  const s = raw.trim().replace(/^'/, "");
  if (!s) return null;
  // Take date token before space or 'T' if timestamp is present.
  const datePart = s.split(/[\sT]/)[0] ?? "";

  let iso: string | null = null;
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(datePart);
  if (ymd) {
    iso = `${ymd[1]}-${pad2(Number(ymd[2]))}-${pad2(Number(ymd[3]))}`;
  } else {
    const dmy = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(datePart);
    if (dmy) {
      const yearNum = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
      iso = `${yearNum}-${pad2(Number(dmy[2]))}-${pad2(Number(dmy[1]))}`;
    }
  }

  return iso && isValidDate(iso) ? iso : null;
}

/**
 * Parses Rupiah / bank CSV numeric strings into positive integer Rupiah plus explicit sign.
 * Supports: "25000", "1.500.000", "1.500.000,00", "Rp 1.500.000,00", "1,500,000.00",
 * "-25.000", "(25.000)", "25.000 DB", "25.000 CR".
 */
export function parseImportAmount(raw: string): { amount: number; sign: 1 | -1 | 0 } | null {
  let s = raw.trim().replace(/^'/, "");
  if (!s) return null;

  let sign: 1 | -1 | 0 = 0;

  // Accounting parentheses e.g. "(150.000)"
  if (s.startsWith("(") && s.endsWith(")")) {
    sign = -1;
    s = s.slice(1, -1).trim();
  }

  // Trailing DB / DR / CR / K marker
  const trailingDc = /\s*(DB|DR|DEBIT|CR|KREDIT|K)$/i.exec(s);
  if (trailingDc) {
    const marker = trailingDc[1].toUpperCase();
    sign = marker === "CR" || marker === "KREDIT" || marker === "K" ? 1 : -1;
    s = s.slice(0, trailingDc.index).trim();
  }

  // Strip currency prefix
  s = s.replace(/^(rp\.?|idr)\s*/i, "").trim();

  // Leading + / -
  if (s.startsWith("-")) {
    sign = -1;
    s = s.slice(1).trim();
  } else if (s.startsWith("+")) {
    sign = 1;
    s = s.slice(1).trim();
  }

  // Strip currency prefix again if it appeared after sign (e.g. "-Rp 25.000")
  s = s.replace(/^(rp\.?|idr)\s*/i, "").replace(/\s/g, "");
  if (!s) return null;

  let value: number | null = null;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) {
    // Indonesian thousands "." and optional "," decimal
    value = Number(s.replace(/\./g, "").replace(",", "."));
  } else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) {
    // English/BCA thousands "," and optional "." decimal
    value = Number(s.replace(/,/g, ""));
  } else if (/^\d+([.,]\d{1,2})?$/.test(s)) {
    // Plain digits with optional decimal
    value = Number(s.replace(",", "."));
  }

  if (value == null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < 1 || rounded > MAX_AMOUNT) return null;

  return { amount: rounded, sign };
}

/** Normalizes a transaction note for duplicate comparison. */
export function normalizeNote(note: string | null | undefined): string {
  return (note ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Returns true if two notes are identical or (when non-trivial) one contains the other. */
export function notesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeNote(a);
  const nb = normalizeNote(b);
  if (na === nb) return true;
  if (na.length >= 3 && nb.length >= 3 && (na.includes(nb) || nb.includes(na))) return true;
  return false;
}

const cleanNote = (raw: string | undefined): string | null => {
  if (!raw) return null;
  // Reverse Excel formula-escape prefix added by lib/csv.ts (`'=`, `'+`, `'-`, `'@`)
  const unescaped = raw.trim().replace(/^'(?=[=+\-@])/, "");
  return unescaped.slice(0, 500) || null;
};

const normHeader = (h: string) => h.trim().toLowerCase().replace(/[\s_-]+/g, " ");

function findCol(headers: string[], aliases: string[]): number {
  for (const alias of aliases) {
    const idx = headers.indexOf(alias);
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseDcType(raw: string | undefined): "income" | "expense" | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (["db", "d", "dr", "debit", "debet", "keluar", "expense", "pengeluaran", "out"].includes(s)) return "expense";
  if (["cr", "c", "k", "credit", "kredit", "masuk", "income", "pemasukan", "in"].includes(s)) return "income";
  return null;
}

/**
 * Parses a CSV file (Finance Tracker export or Indonesian bank statement),
 * applies auto-categorization rules, and flags likely duplicates against existing DB rows.
 */
export function previewCsvImport(db: Db, csvText: string, defaultAccountId: number): CsvPreviewResult {
  const targetAcc = db.select().from(accounts).where(eq(accounts.id, defaultAccountId)).get();
  if (!targetAcc) throw new DomainError("Akun tujuan tidak ditemukan");
  if (targetAcc.archived) throw new DomainError("Akun tujuan sudah diarsip");

  const { delimiter, rows: rawRows } = parseCsv(csvText);
  if (rawRows.length < 2) {
    throw new DomainError("File CSV kosong atau hanya berisi header");
  }

  const headers = rawRows[0].map(normHeader);
  const isFinanceTracker =
    headers.includes("tanggal") && headers.includes("tipe") && headers.includes("jumlah") && headers.includes("akun");
  const format: CsvFormat = isFinanceTracker ? "finance-tracker" : "bank";

  const activeAccounts = db.select().from(accounts).where(eq(accounts.archived, false)).all();
  const activeCategories = db.select().from(categories).where(eq(categories.archived, false)).all();
  const rules = listCategoryRules(db);
  const existingTxns = db.select().from(transactions).all();

  const accByName = new Map(activeAccounts.map((a) => [a.name.trim().toLowerCase(), a.id]));
  const catByKindAndName = new Map(activeCategories.map((c) => [`${c.kind}:${c.name.trim().toLowerCase()}`, c.id]));

  // Pre-index existing transactions by (accountId|occurredOn|type|amount) for fast duplicate checks.
  const existingByKey = new Map<string, { id: number; note: string | null }[]>();
  for (const t of existingTxns) {
    const key = `${t.accountId}|${t.occurredOn}|${t.type}|${t.amount}`;
    const list = existingByKey.get(key);
    if (list) list.push({ id: t.id, note: t.note });
    else existingByKey.set(key, [{ id: t.id, note: t.note }]);
  }

  // Column indices
  const dateCol = findCol(headers, ["tanggal", "tgl", "date", "tanggal transaksi", "tgl transaksi", "transaction date", "posting date", "waktu"]);
  const noteCol = findCol(headers, ["catatan", "keterangan", "deskripsi", "uraian", "berita", "description", "memo", "note", "detail", "remark", "nama transaksi"]);
  const typeCol = findCol(headers, ["tipe", "type", "jenis", "d/c", "db/cr", "cr/db", "dk", "mutasi tipe"]);
  const amountCol = findCol(headers, ["jumlah", "nominal", "amount", "nilai", "mutasi", "total", "transaksi"]);
  const debitCol = findCol(headers, ["debit", "debet", "db", "keluar", "pengeluaran", "uang keluar", "mutasi debit", "dr"]);
  const creditCol = findCol(headers, ["kredit", "credit", "cr", "masuk", "pemasukan", "uang masuk", "mutasi kredit"]);
  const catCol = findCol(headers, ["kategori", "category"]);
  const accCol = findCol(headers, ["akun", "account"]);
  const toAccCol = findCol(headers, ["akun tujuan", "to account"]);

  if (dateCol === -1) {
    throw new DomainError("Kolom tanggal tidak ditemukan di header CSV");
  }
  if (amountCol === -1 && debitCol === -1 && creditCol === -1) {
    throw new DomainError("Kolom jumlah atau debit/kredit tidak ditemukan di header CSV");
  }

  const parsedRows: CsvPreviewRow[] = [];
  const skipped: CsvSkippedRow[] = [];

  for (let i = 1; i < rawRows.length; i++) {
    const cells = rawRows[i];
    const line = i + 1;
    if (cells.every((c) => c.trim() === "")) continue;

    const occurredOn = parseImportDate(cells[dateCol] ?? "");
    if (!occurredOn) {
      skipped.push({ line, reason: "Tanggal tidak valid atau baris ringkasan" });
      continue;
    }

    const note = noteCol !== -1 ? cleanNote(cells[noteCol]) : null;
    let type: Transaction["type"] = "expense";
    let amount: number | null = null;
    let accountId = defaultAccountId;
    let toAccountId: number | null = null;
    let categoryId: number | null = null;

    if (isFinanceTracker) {
      const rawType = (cells[typeCol] ?? "").trim().toLowerCase();
      if (rawType === "transfer") {
        type = "transfer";
      } else {
        const dc = parseDcType(rawType);
        if (!dc) {
          skipped.push({ line, reason: `Tipe transaksi tidak dikenal: "${cells[typeCol] ?? ""}"` });
          continue;
        }
        type = dc;
      }

      const amt = parseImportAmount(cells[amountCol] ?? "");
      if (!amt) {
        skipped.push({ line, reason: "Nominal tidak valid atau 0" });
        continue;
      }
      amount = amt.amount;

      if (accCol !== -1) {
        const accName = (cells[accCol] ?? "").trim().toLowerCase();
        if (accName && accByName.has(accName)) accountId = accByName.get(accName)!;
      }
      if (type === "transfer" && toAccCol !== -1) {
        const toName = (cells[toAccCol] ?? "").trim().toLowerCase();
        if (toName && accByName.has(toName)) toAccountId = accByName.get(toName)!;
      }
      if (type !== "transfer" && catCol !== -1) {
        const catName = (cells[catCol] ?? "").trim().toLowerCase();
        if (catName) categoryId = catByKindAndName.get(`${type}:${catName}`) ?? null;
      }
    } else {
      // Generic Indonesian bank CSV
      const debitAmt = debitCol !== -1 ? parseImportAmount(cells[debitCol] ?? "") : null;
      const creditAmt = creditCol !== -1 ? parseImportAmount(cells[creditCol] ?? "") : null;

      if (debitAmt && !creditAmt) {
        type = "expense";
        amount = debitAmt.amount;
      } else if (creditAmt && !debitAmt) {
        type = "income";
        amount = creditAmt.amount;
      } else if (debitAmt && creditAmt) {
        skipped.push({ line, reason: "Debit dan kredit keduanya terisi" });
        continue;
      } else if (amountCol !== -1) {
        const amt = parseImportAmount(cells[amountCol] ?? "");
        if (!amt) {
          skipped.push({ line, reason: "Nominal kosong, 0, atau tidak valid" });
          continue;
        }
        amount = amt.amount;
        const dcFromCol = typeCol !== -1 ? parseDcType(cells[typeCol]) : null;
        if (dcFromCol) {
          type = dcFromCol;
        } else if (amt.sign === 1) {
          type = "income";
        } else {
          // Explicit minus/DB or unsigned single column defaults to expense
          type = "expense";
        }
      } else {
        skipped.push({ line, reason: "Nominal kosong atau 0" });
        continue;
      }

      if (catCol !== -1) {
        const catName = (cells[catCol] ?? "").trim().toLowerCase();
        if (catName) categoryId = catByKindAndName.get(`${type}:${catName}`) ?? null;
      }
    }

    let autoCategorized = false;
    let matchedRuleKeyword: string | null = null;
    if (type !== "transfer" && categoryId == null && note) {
      const matchedId = matchCategoryRule(note, type, rules);
      if (matchedId != null) {
        categoryId = matchedId;
        autoCategorized = true;
        const matchedRule = rules.find(
          (r) =>
            r.categoryId === matchedId &&
            !r.categoryArchived &&
            r.categoryKind === type &&
            note.toLowerCase().includes(r.keyword.trim().toLowerCase()),
        );
        matchedRuleKeyword = matchedRule?.keyword ?? null;
      }
    }

    const dupKey = `${accountId}|${occurredOn}|${type}|${amount}`;
    const candidates = existingByKey.get(dupKey) ?? [];
    const dupMatch = candidates.find((c) => notesMatch(c.note, note));

    parsedRows.push({
      line,
      occurredOn,
      type,
      amount,
      accountId,
      toAccountId,
      categoryId,
      note,
      isDuplicate: Boolean(dupMatch),
      duplicateOfId: dupMatch?.id ?? null,
      autoCategorized,
      matchedRuleKeyword,
    });
  }

  return { format, delimiter, rows: parsedRows, skipped };
}

/**
 * Inserts multiple transactions atomically in a single SQLite transaction,
 * validating every row with txnInputSchema and domain rules.
 */
export function importTransactions(db: Db, rows: TxnInput[]): { imported: number; ids: number[] } {
  if (rows.length === 0) return { imported: 0, ids: [] };

  return db.transaction((tx) => {
    const accountCache = new Map(tx.select().from(accounts).all().map((a) => [a.id, a]));
    const categoryCache = new Map(tx.select().from(categories).all().map((c) => [c.id, c]));
    const ids: number[] = [];

    for (let i = 0; i < rows.length; i++) {
      const rowNum = i + 1;
      let parsed: ReturnType<typeof txnInputSchema.parse>;
      try {
        parsed = txnInputSchema.parse(rows[i]);
      } catch (err) {
        if (err instanceof ZodError) {
          const msg = err.issues[0]?.message ?? "Data tidak valid";
          throw new DomainError(`Baris ${rowNum}: ${msg}`);
        }
        throw err;
      }

      const acc = accountCache.get(parsed.accountId);
      if (!acc) throw new DomainError(`Baris ${rowNum}: Akun tidak ditemukan`);
      if (acc.archived) throw new DomainError(`Baris ${rowNum}: Akun sudah diarsip`);

      if (parsed.type === "transfer") {
        if (parsed.toAccountId == null || parsed.toAccountId === parsed.accountId) {
          throw new DomainError(`Baris ${rowNum}: Transfer butuh akun tujuan yang berbeda`);
        }
        if (parsed.categoryId != null) {
          throw new DomainError(`Baris ${rowNum}: Transfer tidak memakai kategori`);
        }
        const toAcc = accountCache.get(parsed.toAccountId);
        if (!toAcc) throw new DomainError(`Baris ${rowNum}: Akun tujuan tidak ditemukan`);
        if (toAcc.archived) throw new DomainError(`Baris ${rowNum}: Akun tujuan sudah diarsip`);
      } else {
        const cat = parsed.categoryId == null ? undefined : categoryCache.get(parsed.categoryId);
        if (!cat || cat.kind !== parsed.type) {
          throw new DomainError(`Baris ${rowNum}: Kategori tidak cocok dengan tipe transaksi`);
        }
      }

      const { id } = tx
        .insert(transactions)
        .values({
          occurredOn: parsed.occurredOn,
          type: parsed.type,
          amount: parsed.amount,
          accountId: parsed.accountId,
          toAccountId: parsed.type === "transfer" ? parsed.toAccountId! : null,
          categoryId: parsed.type === "transfer" ? null : parsed.categoryId!,
          note: parsed.note?.trim() || null,
          source: "manual",
          externalId: parsed.externalId ?? null,
        })
        .returning({ id: transactions.id })
        .get();
      ids.push(id);
    }

    return { imported: ids.length, ids };
  });
}
