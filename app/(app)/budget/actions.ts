"use server";

import { revalidatePath } from "next/cache";
import { formText, guarded, type ActionState } from "@/lib/action";
import { requireSession } from "@/lib/auth/session";
import { setMonthlyBudget } from "@/lib/data/categories";
import { getDb } from "@/lib/db";
import { monthLabel } from "@/lib/labels";
import { parseBalance } from "@/lib/money";

export async function setBudgetAction(id: number, month: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  await requireSession();
  return guarded(
    () => {
      const raw = formText(fd, "budget");
      // Empty = no budget for this category in this month; NaN lets setMonthlyBudget reject bad numbers.
      const amount = raw ? (parseBalance(raw) ?? NaN) : null;
      setMonthlyBudget(getDb(), id, month, amount);
      revalidatePath("/", "layout");
    },
    `Budget ${monthLabel(month)} disimpan`,
  );
}
