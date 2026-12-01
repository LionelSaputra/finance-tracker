import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ActionForm";
import { TransactionForm } from "@/components/TransactionForm";
import { requireSession } from "@/lib/auth/session";
import { listCategoriesByUsage } from "@/lib/data/categories";
import { loadAccounts } from "@/lib/data/load";
import { todayJakarta } from "@/lib/dates";
import { getDb } from "@/lib/db";
import { transactions } from "@/lib/db/schema";
import { removeTransaction } from "../actions";

export default async function EditTransactionPage({ params }: PageProps<"/transaksi/[id]">) {
  await requireSession();
  const db = getDb();
  const id = Number((await params).id);
  const t = Number.isInteger(id) && id > 0 ? db.select().from(transactions).where(eq(transactions.id, id)).get() : undefined;
  if (!t) notFound();
  return (
    <div className="mx-auto max-w-lg space-y-6 py-5">
      <h1 className="font-narrow text-3xl font-bold">Ubah transaksi</h1>
      {t.source === "trading" && <p className="text-sm text-ink-2">Dicatat oleh aplikasi trading.</p>}
      <TransactionForm
        accounts={loadAccounts(db).filter((a) => !a.archived)}
        categories={{ expense: listCategoriesByUsage(db, "expense"), income: listCategoriesByUsage(db, "income") }}
        defaults={{ accountId: t.accountId, occurredOn: todayJakarta() }}
        initial={t}
      />
      <ActionForm action={removeTransaction.bind(null, t.id)} submitLabel="Hapus transaksi" danger confirm="Hapus transaksi ini?" />
    </div>
  );
}
