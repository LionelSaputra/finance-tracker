import { beforeEach, describe, expect, it } from "vitest";
import { toCsv } from "./csv";
import { archiveAccount, createAccount } from "./data/accounts";
import { archiveCategory } from "./data/categories";
import { loadFinanceData } from "./data/load";
import { createCategoryRule, deleteCategoryRule, listCategoryRules, matchCategoryRule } from "./data/rules";
import { createTransaction } from "./data/transactions";
import { createDb, type Db } from "./db";
import { migrateDb } from "./db/migrate";
import { seedDefaults } from "./db/seed";
import {
  importTransactions,
  notesMatch,
  parseCsv,
  parseImportAmount,
  parseImportDate,
  previewCsvImport,
} from "./import-csv";

let db: Db;
let bca: number;
let dompet: number;
const catId = (name: string) => loadFinanceData(db).categories.find((c) => c.name === name)!.id;

beforeEach(() => {
  db = createDb(":memory:");
  migrateDb(db);
  seedDefaults(db);
  bca = createAccount(db, { name: "BCA", kind: "spending", openingBalance: 1_000_000 });
  dompet = createAccount(db, { name: "Dompet", kind: "spending", openingBalance: 200_000 });
});

describe("parseCsv", () => {
  it("handles UTF-8 BOM, comma and semicolon delimiters, quotes, escaped quotes, and embedded newlines", () => {
    const commaCsv = '\uFEFFtanggal,keterangan,jumlah\r\n2026-11-20,"Kopi, ""enak""\nbaris 2",25000\r\n';
    const parsedComma = parseCsv(commaCsv);
    expect(parsedComma.delimiter).toBe(",");
    expect(parsedComma.rows).toEqual([
      ["tanggal", "keterangan", "jumlah"],
      ["2026-11-20", 'Kopi, "enak"\nbaris 2', "25000"],
    ]);

    const semiCsv = 'Tanggal;Keterangan;Debit;Kredit\n20/11/2026;"Indomaret; cabang A";1.500.000,00;\n';
    const parsedSemi = parseCsv(semiCsv);
    expect(parsedSemi.delimiter).toBe(";");
    expect(parsedSemi.rows).toEqual([
      ["Tanggal", "Keterangan", "Debit", "Kredit"],
      ["20/11/2026", "Indomaret; cabang A", "1.500.000,00", ""],
    ]);
  });
});

describe("parseImportDate", () => {
  it("parses ISO and Indonesian date formats with optional timestamps", () => {
    expect(parseImportDate("2026-11-20")).toBe("2026-11-20");
    expect(parseImportDate("2026/11/5")).toBe("2026-11-05");
    expect(parseImportDate("20/11/2026")).toBe("2026-11-20");
    expect(parseImportDate("5-1-2026")).toBe("2026-01-05");
    expect(parseImportDate("20/11/26 14:30:00")).toBe("2026-11-20");
  });

  it("rejects invalid and impossible dates", () => {
    expect(parseImportDate("31/02/2026")).toBeNull();
    expect(parseImportDate("2026-02-30")).toBeNull();
    expect(parseImportDate("Saldo Awal")).toBeNull();
    expect(parseImportDate("")).toBeNull();
  });
});

describe("parseImportAmount", () => {
  it("parses Indonesian Rupiah, plain digits, BCA comma-thousands, and signs", () => {
    expect(parseImportAmount("25000")).toEqual({ amount: 25_000, sign: 0 });
    expect(parseImportAmount("1.500.000,00")).toEqual({ amount: 1_500_000, sign: 0 });
    expect(parseImportAmount("Rp 1.500.000")).toEqual({ amount: 1_500_000, sign: 0 });
    expect(parseImportAmount("1,500,000.00")).toEqual({ amount: 1_500_000, sign: 0 });
    expect(parseImportAmount("-25.000")).toEqual({ amount: 25_000, sign: -1 });
    expect(parseImportAmount("(45.000,00)")).toEqual({ amount: 45_000, sign: -1 });
    expect(parseImportAmount("75.000 DB")).toEqual({ amount: 75_000, sign: -1 });
    expect(parseImportAmount("5.000.000 CR")).toEqual({ amount: 5_000_000, sign: 1 });
    expect(parseImportAmount("+100000")).toEqual({ amount: 100_000, sign: 1 });
  });

  it("rejects zero and non-numeric values", () => {
    expect(parseImportAmount("0")).toBeNull();
    expect(parseImportAmount("0,00")).toBeNull();
    expect(parseImportAmount("abc")).toBeNull();
    expect(parseImportAmount("")).toBeNull();
  });
});

describe("category rules", () => {
  it("creates, lists longest-first, prevents case-insensitive duplicates, and deletes rules", () => {
    const id1 = createCategoryRule(db, { keyword: "gojek", categoryId: catId("Transportasi") });
    const id2 = createCategoryRule(db, { keyword: "gojek food", categoryId: catId("Makan") });
    expect(listCategoryRules(db).map((r) => r.keyword)).toEqual(["gojek food", "gojek"]);

    expect(() => createCategoryRule(db, { keyword: "GOJEK", categoryId: catId("Makan") })).toThrow(
      "Aturan untuk kata kunci ini sudah ada",
    );

    const archivedCat = catId("Hiburan");
    archiveCategory(db, archivedCat);
    expect(() => createCategoryRule(db, { keyword: "bioskop", categoryId: archivedCat })).toThrow(
      "Kategori sudah diarsip",
    );

    deleteCategoryRule(db, id1);
    expect(listCategoryRules(db).map((r) => r.id)).toEqual([id2]);
    expect(() => deleteCategoryRule(db, 9999)).toThrow("Aturan tidak ditemukan");
  });

  it("matches longest keyword first and respects transaction type", () => {
    createCategoryRule(db, { keyword: "gojek", categoryId: catId("Transportasi") });
    createCategoryRule(db, { keyword: "gojek food", categoryId: catId("Makan") });
    createCategoryRule(db, { keyword: "gaji", categoryId: catId("Gaji") });
    const rules = listCategoryRules(db);

    expect(matchCategoryRule("QRIS GOJEK FOOD MARTABAK", "expense", rules)).toBe(catId("Makan"));
    expect(matchCategoryRule("QRIS GOJEK RIDE", "expense", rules)).toBe(catId("Transportasi"));
    // Income rule should not match expense and vice versa
    expect(matchCategoryRule("TRANSFER GAJI NOV", "expense", rules)).toBeNull();
    expect(matchCategoryRule("TRANSFER GAJI NOV", "income", rules)).toBe(catId("Gaji"));
    expect(matchCategoryRule("GOJEK", "transfer", rules)).toBeNull();
  });
});

describe("previewCsvImport", () => {
  it("parses Finance Tracker export format including transfers and formula-escaped notes", () => {
    const csv = toCsv([
      ["tanggal", "tipe", "jumlah", "akun", "akun_tujuan", "kategori", "catatan", "sumber"],
      ["2026-11-20", "expense", 35000, "BCA", "", "Makan", "=Nasi padang", "manual"],
      ["2026-11-21", "transfer", 100000, "BCA", "Dompet", "", "Tarik tunai", "manual"],
    ]);

    const preview = previewCsvImport(db, `\uFEFF${csv}`, bca);
    expect(preview.format).toBe("finance-tracker");
    expect(preview.delimiter).toBe(",");
    expect(preview.skipped).toEqual([]);
    expect(preview.rows).toHaveLength(2);
    expect(preview.rows[0]).toMatchObject({
      occurredOn: "2026-11-20",
      type: "expense",
      amount: 35_000,
      accountId: bca,
      categoryId: catId("Makan"),
      note: "=Nasi padang",
      isDuplicate: false,
      autoCategorized: false,
    });
    expect(preview.rows[1]).toMatchObject({
      occurredOn: "2026-11-21",
      type: "transfer",
      amount: 100_000,
      accountId: bca,
      toAccountId: dompet,
      categoryId: null,
      note: "Tarik tunai",
    });
  });

  it("parses Indonesian semicolon bank CSV with debit/kredit, auto-categorizes, skips summary rows, and flags duplicates", () => {
    createCategoryRule(db, { keyword: "indomaret", categoryId: catId("Belanja") });
    createCategoryRule(db, { keyword: "payroll", categoryId: catId("Gaji") });

    // Existing transaction in BCA to trigger duplicate detection
    createTransaction(db, {
      occurredOn: "2026-11-18",
      type: "expense",
      amount: 54_000,
      accountId: bca,
      categoryId: catId("Belanja"),
      note: "QRIS Indomaret Sudirman",
    });

    const bankCsv = [
      "Tanggal;Keterangan;Debit;Kredit",
      "18/11/2026;QRIS INDOMARET SUDIRMAN JAKARTA;54.000,00;",
      "19-11-2026;PAYROLL PT CONTOH;;8.500.000,00",
      "20/11/2026;Kopi Kenangan;28.000;",
      "Saldo Akhir;;0;0",
    ].join("\r\n");

    const preview = previewCsvImport(db, bankCsv, bca);
    expect(preview.format).toBe("bank");
    expect(preview.delimiter).toBe(";");
    expect(preview.skipped).toHaveLength(1);
    expect(preview.skipped[0].line).toBe(5);
    expect(preview.rows).toHaveLength(3);

    // Row 1: duplicate + auto-categorized
    expect(preview.rows[0]).toMatchObject({
      occurredOn: "2026-11-18",
      type: "expense",
      amount: 54_000,
      categoryId: catId("Belanja"),
      autoCategorized: true,
      isDuplicate: true,
    });
    expect(preview.rows[0].duplicateOfId).not.toBeNull();

    // Row 2: income + auto-categorized
    expect(preview.rows[1]).toMatchObject({
      occurredOn: "2026-11-19",
      type: "income",
      amount: 8_500_000,
      categoryId: catId("Gaji"),
      autoCategorized: true,
      isDuplicate: false,
    });

    // Row 3: uncategorized expense
    expect(preview.rows[2]).toMatchObject({
      occurredOn: "2026-11-20",
      type: "expense",
      amount: 28_000,
      categoryId: null,
      autoCategorized: false,
      isDuplicate: false,
    });
  });

  it("flags repeated identical rows inside the same CSV file as duplicates", () => {
    const csv = [
      "Tanggal,Keterangan,Debit,Kredit",
      "20/11/2026,KOPI KENANGAN,25.000,",
      "20/11/2026,KOPI KENANGAN,25.000,",
    ].join("\n");
    const res = previewCsvImport(db, csv, bca);
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].isDuplicate).toBe(false);
    expect(res.rows[1].isDuplicate).toBe(true);
    expect(res.rows[1].duplicateOfId).toBeNull();
  });

  it("matches similar normalized notes and ignores unrelated notes", () => {
    expect(notesMatch("QRIS Indomaret", "qris indomaret sudirman")).toBe(true);
    expect(notesMatch("  Nasi-Goreng! ", "nasi goreng")).toBe(true);
    expect(notesMatch("Kopi", "Bensin")).toBe(false);
    expect(notesMatch(null, "")).toBe(true);
  });
});

describe("importTransactions", () => {
  it("imports valid rows in one transaction", () => {
    const res = importTransactions(db, [
      { occurredOn: "2026-11-20", type: "expense", amount: 30_000, accountId: bca, categoryId: catId("Makan"), note: "Bakso" },
      { occurredOn: "2026-11-21", type: "income", amount: 500_000, accountId: bca, categoryId: catId("Bonus"), note: "Bonus" },
      { occurredOn: "2026-11-22", type: "transfer", amount: 100_000, accountId: bca, toAccountId: dompet, note: "Top up" },
    ]);
    expect(res.imported).toBe(3);
    expect(res.ids).toHaveLength(3);
    expect(loadFinanceData(db).txns).toHaveLength(3);
  });

  it("rolls back the entire batch when any row fails validation", () => {
    expect(() =>
      importTransactions(db, [
        { occurredOn: "2026-11-20", type: "expense", amount: 30_000, accountId: bca, categoryId: catId("Makan"), note: "Valid" },
        // Mismatched category kind (Gaji is income, row is expense)
        { occurredOn: "2026-11-21", type: "expense", amount: 40_000, accountId: bca, categoryId: catId("Gaji"), note: "Salah" },
      ]),
    ).toThrow("Baris 2: Kategori tidak cocok dengan tipe transaksi");

    // Atomic rollback: 0 rows inserted
    expect(loadFinanceData(db).txns).toHaveLength(0);
  });

  it("strips any client-supplied externalId during bulk import", () => {
    const res = importTransactions(db, [
      { occurredOn: "2026-11-20", type: "expense", amount: 15_000, accountId: bca, categoryId: catId("Makan"), externalId: "spoofed-id" },
    ]);
    expect(res.imported).toBe(1);
    expect(loadFinanceData(db).txns[0].externalId).toBeNull();
  });

  it("rejects archived accounts in bulk import", () => {
    const lama = createAccount(db, { name: "Lama", kind: "spending", openingBalance: 0 });
    archiveAccount(db, lama);
    expect(() =>
      importTransactions(db, [
        { occurredOn: "2026-11-20", type: "expense", amount: 10_000, accountId: lama, categoryId: catId("Makan") },
      ]),
    ).toThrow("Baris 1: Akun sudah diarsip");
  });
});
