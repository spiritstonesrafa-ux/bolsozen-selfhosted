import { readAllById } from "./read-pages.server";
import type { AuthedClient } from "@/lib/finance.server";
import { getLocalDateString } from "@/lib/local-date";
import {
  FINANCIAL_CATEGORIES,
  findFinancialCategoryInText,
  normalizeFinancialCategory,
} from "@/lib/financial-validation";

export const EXPENSE_BUDGET_CATEGORIES = FINANCIAL_CATEGORIES.filter(
  (category) => category !== "Salário",
);

export type BudgetStatus = "normal" | "attention" | "reached" | "exceeded";

export type CategoryBudget = {
  id: string;
  category: string;
  limitAmount: number;
  periodStart: string;
  createdAt: string;
  updatedAt: string;
};

export type BudgetProgress = {
  budget: CategoryBudget;
  spent: number;
  scheduled: number;
  projectedRemaining: number;
  remaining: number;
  percentageUsed: number;
  status: BudgetStatus;
};

type BudgetRow = {
  id: string;
  user_id: string;
  category: string;
  limit_amount: number | string;
  period_start: string;
  created_at: string;
  updated_at: string;
};

type BudgetQuery = {
  eq(column: string, value: string): BudgetQuery;
  select(columns: string): BudgetQuery;
  order(
    column: string,
    options: { ascending: boolean },
  ): Promise<{ data: BudgetRow[] | null; error: Error | null }>;
  maybeSingle(): Promise<{ data: BudgetRow | null; error: Error | null }>;
};

type BudgetTableClient = {
  from(table: "category_budgets"): {
    upsert(
      values: Record<string, unknown>,
      options: { onConflict: string },
    ): { select(columns: string): BudgetQuery };
    select(columns: string): BudgetQuery;
    update(values: Record<string, unknown>): BudgetQuery;
  };
};

function budgetTable(supabase: AuthedClient): BudgetTableClient {
  return supabase as unknown as BudgetTableClient;
}

function firstOfMonth(value: string | Date): string {
  const date = typeof value === "string" ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : value;
  if (Number.isNaN(date.getTime())) throw new Error("Período inválido.");
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export function expenseCategory(category: string): string {
  const recognized = findFinancialCategoryInText(category);
  if (!recognized) throw new Error("Categoria de despesa inválida.");
  const canonical = normalizeFinancialCategory(recognized);
  if (!(EXPENSE_BUDGET_CATEGORIES as readonly string[]).includes(canonical))
    throw new Error("Categoria de despesa inválida.");
  return canonical;
}

function toBudget(row: BudgetRow): CategoryBudget {
  return {
    id: row.id,
    category: row.category,
    limitAmount: Number(row.limit_amount),
    periodStart: row.period_start,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function normalizeBudgetPeriod(value: string | Date): string {
  return firstOfMonth(value);
}

export function calculateBudgetProgress(
  budget: CategoryBudget,
  spent: number,
  scheduled = 0,
): BudgetProgress {
  if (!Number.isFinite(spent) || spent < 0) throw new Error("Consumo inválido.");
  if (!Number.isFinite(budget.limitAmount) || budget.limitAmount <= 0)
    throw new Error("Limite inválido.");
  const used = Math.round(spent * 100);
  const limit = Math.round(budget.limitAmount * 100);
  const percentageUsed = (used / limit) * 100;
  return {
    budget,
    spent,
    scheduled,
    remaining: Math.round((budget.limitAmount - spent) * 100) / 100,
    projectedRemaining: Math.round((budget.limitAmount - spent - scheduled) * 100) / 100,
    percentageUsed,
    status:
      used > limit
        ? "exceeded"
        : used === limit
          ? "reached"
          : percentageUsed >= 80
            ? "attention"
            : "normal",
  };
}

export function mostCommittedProgress(progress: BudgetProgress[]): BudgetProgress | null {
  return (
    [...progress].sort(
      (left, right) =>
        right.percentageUsed - left.percentageUsed ||
        left.budget.category.localeCompare(right.budget.category),
    )[0] ?? null
  );
}

export async function setCategoryBudget(
  supabase: AuthedClient,
  userId: string,
  input: { category: string; limitAmount: number; period: string | Date },
): Promise<CategoryBudget> {
  const category = expenseCategory(input.category);
  if (!Number.isFinite(input.limitAmount) || input.limitAmount <= 0)
    throw new Error("O limite deve ser positivo.");
  const periodStart = firstOfMonth(input.period ?? getLocalDateString());
  const { data, error } = await budgetTable(supabase)
    .from("category_budgets")
    .upsert(
      {
        user_id: userId,
        category,
        limit_amount: input.limitAmount,
        period_start: periodStart,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,category,period_start" },
    )
    .select("*")
    .maybeSingle();
  if (error || !data) throw error ?? new Error("Nao foi possivel salvar o orcamento.");
  return toBudget(data);
}
export async function getCategoryBudget(
  supabase: AuthedClient,
  userId: string,
  categoryInput: string,
  period: string | Date,
) {
  const category = expenseCategory(categoryInput);
  const periodStart = firstOfMonth(period);
  const { data, error } = await budgetTable(supabase)
    .from("category_budgets")
    .select("*")
    .eq("user_id", userId)
    .eq("category", category)
    .eq("period_start", periodStart)
    .maybeSingle();
  if (error) throw error;
  return data ? toBudget(data) : null;
}

export async function listCategoryBudgets(
  supabase: AuthedClient,
  userId: string,
  period: string | Date,
) {
  const periodStart = firstOfMonth(period);
  const { data, error } = await budgetTable(supabase)
    .from("category_budgets")
    .select("*")
    .eq("user_id", userId)
    .eq("period_start", periodStart)
    .order("category", { ascending: true });
  if (error) throw error;
  return (data ?? []).map(toBudget);
}

export async function updateBudgetLimit(
  supabase: AuthedClient,
  userId: string,
  id: string,
  limitAmount: number,
) {
  if (!Number.isFinite(limitAmount) || limitAmount <= 0)
    throw new Error("O limite deve ser positivo.");
  const { data, error } = await budgetTable(supabase)
    .from("category_budgets")
    .update({ limit_amount: limitAmount, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId)
    .select("*")
    .maybeSingle();
  if (error || !data) throw error ?? new Error("Orcamento nao encontrado.");
  return toBudget(data);
}
export function budgetPeriodEnd(periodStart: string): string {
  const date = new Date(`${firstOfMonth(periodStart)}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

type BudgetExpense = { amount: number | string; occurred_at: string };
export function progressFromExpenses(
  budget: CategoryBudget,
  rows: BudgetExpense[],
  today = getLocalDateString(),
) {
  let spent = 0,
    scheduled = 0;
  for (const row of rows) {
    const cents = Math.round(Number(row.amount) * 100);
    if (row.occurred_at > today) scheduled += cents;
    else spent += cents;
  }
  return calculateBudgetProgress(budget, spent / 100, scheduled / 100);
}

export async function getBudgetProgress(
  supabase: AuthedClient,
  userId: string,
  budget: CategoryBudget,
  today = getLocalDateString(),
) {
  const rows = await readAllById((after) => {
    const query = supabase
      .from("transactions")
      .select("id, amount, occurred_at", { count: "exact" })
      .eq("user_id", userId)
      .eq("kind", "expense")
      .eq("category", budget.category)
      .gte("occurred_at", budget.periodStart)
      .lt("occurred_at", budgetPeriodEnd(budget.periodStart))
      .order("id")
      .limit(1000);
    return after ? query.gt("id", after) : query;
  });
  return progressFromExpenses(budget, rows, today);
}
export async function calculateBudgetSpent(
  supabase: AuthedClient,
  userId: string,
  budget: CategoryBudget,
  today = getLocalDateString(),
) {
  return (await getBudgetProgress(supabase, userId, budget, today)).spent;
}

export async function getMostCommittedBudget(
  supabase: AuthedClient,
  userId: string,
  period: string | Date,
) {
  const budgets = await listCategoryBudgets(supabase, userId, period);
  const progress = await Promise.all(
    budgets.map((budget) => getBudgetProgress(supabase, userId, budget)),
  );
  return mostCommittedProgress(progress);
}

export async function listExceededBudgets(
  supabase: AuthedClient,
  userId: string,
  period: string | Date,
) {
  const budgets = await listCategoryBudgets(supabase, userId, period);
  const progress = await Promise.all(
    budgets.map((budget) => getBudgetProgress(supabase, userId, budget)),
  );
  return progress.filter((item) => item.status === "exceeded");
}
