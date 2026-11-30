import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { categories, categoryRules, type Category } from "../db/schema";
import { DomainError } from "../validation";

export type CategoryRuleItem = {
  id: number;
  keyword: string;
  categoryId: number;
  createdAt: string;
  categoryName: string;
  categoryKind: Category["kind"];
  categoryArchived: boolean;
};

/** Lists all auto-categorization rules, longest keyword first for deterministic precedence. */
export function listCategoryRules(db: Db): CategoryRuleItem[] {
  const rows = db
    .select({
      id: categoryRules.id,
      keyword: categoryRules.keyword,
      categoryId: categoryRules.categoryId,
      createdAt: categoryRules.createdAt,
      categoryName: categories.name,
      categoryKind: categories.kind,
      categoryArchived: categories.archived,
    })
    .from(categoryRules)
    .innerJoin(categories, eq(categories.id, categoryRules.categoryId))
    .all();

  return rows.sort((a, b) => b.keyword.length - a.keyword.length || a.keyword.localeCompare(b.keyword, "id"));
}

export function createCategoryRule(db: Db, input: { keyword: string; categoryId: number }): number {
  const keyword = input.keyword.trim();
  if (!keyword) throw new DomainError("Kata kunci wajib diisi");
  if (keyword.length > 80) throw new DomainError("Kata kunci maksimal 80 karakter");
  if (!Number.isInteger(input.categoryId) || input.categoryId <= 0) {
    throw new DomainError("Kategori tidak valid");
  }

  const cat = db.select().from(categories).where(eq(categories.id, input.categoryId)).get();
  if (!cat) throw new DomainError("Kategori tidak ditemukan");
  if (cat.archived) throw new DomainError("Kategori sudah diarsip");

  const lower = keyword.toLowerCase();
  const existing = db.select({ keyword: categoryRules.keyword }).from(categoryRules).all();
  if (existing.some((r) => r.keyword.trim().toLowerCase() === lower)) {
    throw new DomainError("Aturan untuk kata kunci ini sudah ada");
  }

  return db
    .insert(categoryRules)
    .values({ keyword, categoryId: cat.id })
    .returning({ id: categoryRules.id })
    .get().id;
}

export function deleteCategoryRule(db: Db, id: number): void {
  const res = db.delete(categoryRules).where(eq(categoryRules.id, id)).run();
  if (res.changes === 0) throw new DomainError("Aturan tidak ditemukan");
}

export type MatchableRule = {
  keyword: string;
  categoryId: number;
  categoryKind?: Category["kind"];
  categoryArchived?: boolean;
};

/**
 * Finds the best matching categoryId for a transaction note using case-insensitive substring matching.
 * Longest keyword wins; rules whose category kind does not match the transaction type are ignored.
 */
export function matchCategoryRule(
  note: string | null | undefined,
  type: "income" | "expense" | "transfer",
  rules: MatchableRule[],
): number | null {
  if (type === "transfer" || !note) return null;
  const haystack = note.trim().toLowerCase();
  if (!haystack) return null;

  const sorted = [...rules]
    .filter((r) => !r.categoryArchived && (!r.categoryKind || r.categoryKind === type) && r.keyword.trim().length > 0)
    .sort((a, b) => b.keyword.trim().length - a.keyword.trim().length || a.keyword.localeCompare(b.keyword, "id"));

  for (const rule of sorted) {
    if (haystack.includes(rule.keyword.trim().toLowerCase())) {
      return rule.categoryId;
    }
  }
  return null;
}
