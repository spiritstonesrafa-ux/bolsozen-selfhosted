import { readAllById } from "./read-pages.server";
import type { AuthedClient } from "@/lib/finance.server";

export type FinancialQueryPeriod = {
  start: string;
  end: string;
  label: string;
  payment?: string;
};

export type FinancialQueryRow = {
  kind: "income" | "expense";
  amount: number | string;
  category: string;
  description: string | null;
  occurred_at: string;
};

export type CategorySummary = {
  category: string;
  total: number;
  count: number;
};

async function loadRows(
  supabase: AuthedClient,
  period: FinancialQueryPeriod,
  kind: "income" | "expense",
  category?: string,
): Promise<FinancialQueryRow[]> {
  const rows = await readAllById((after) => {
    let query = supabase
      .from("transactions")
      .select("id,kind, amount, category, description, occurred_at", { count: "exact" })
      .eq("kind", kind)
      .gte("occurred_at", period.start)
      .lte("occurred_at", period.end)
      .order("id")
      .limit(1000);
    if (period.payment) query = query.eq("payment_method", period.payment);
    if (category) query = query.eq("category", category);
    return after ? query.gt("id", after) : query;
  });
  return rows.sort((a, b) => Number(b.amount) - Number(a.amount)) as FinancialQueryRow[];
}

export async function categoryTotal(
  supabase: AuthedClient,
  period: FinancialQueryPeriod,
  kind: "income" | "expense",
  category: string,
) {
  const rows = await loadRows(supabase, period, kind, category);
  return {
    total: rows.reduce((sum, row) => sum + Number(row.amount), 0),
    count: rows.length,
    category,
    period,
  };
}

export async function largestExpense(supabase: AuthedClient, period: FinancialQueryPeriod) {
  const rows = await loadRows(supabase, period, "expense");
  return { row: rows[0] ?? null, period };
}

export async function expenseCategoryBreakdown(
  supabase: AuthedClient,
  period: FinancialQueryPeriod,
): Promise<{ categories: CategorySummary[]; total: number; period: FinancialQueryPeriod }> {
  const rows = await loadRows(supabase, period, "expense");
  const grouped = new Map<string, CategorySummary>();
  for (const row of rows) {
    const current = grouped.get(row.category) ?? { category: row.category, total: 0, count: 0 };
    current.total += Number(row.amount);
    current.count += 1;
    grouped.set(row.category, current);
  }
  const categories = [...grouped.values()].sort((a, b) => b.total - a.total);
  return { categories, total: categories.reduce((sum, row) => sum + row.total, 0), period };
}
