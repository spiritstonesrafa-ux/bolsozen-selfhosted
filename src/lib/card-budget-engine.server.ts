import type { AuthedClient } from "@/lib/finance.server";
import { assertActiveOwnedCreditCard } from "@/lib/credit-cards.server";
import { z } from "zod";

export type CardBudget = {
  id: string;
  cardId: string;
  limitAmount: number;
  periodStart: string;
  createdAt: string;
  updatedAt: string;
};

export type CardBudgetSummary = CardBudget & {
  cardName: string;
  spentAmount: number;
  remainingAmount: number;
  overAmount: number;
  percentageUsed: number;
};

type BudgetRow = {
  id: string;
  user_id: string;
  card_id: string;
  limit_amount: number | string;
  period_start: string;
  created_at: string;
  updated_at: string;
};
type CardRow = { id: string; name: string; active: boolean };
type TransactionRow = {
  card_id: string | null;
  amount: number | string;
  kind: string;
  payment_method: string | null;
  occurred_at: string;
  category?: string;
};
type Query<Row = BudgetRow> = {
  eq(column: string, value: string): Query<Row>;
  gte(column: string, value: string): Query<Row>;
  lt(column: string, value: string): Query<Row>;
  order(column: string, options: { ascending: boolean }): Query<Row>;
  select(columns: string): Query<Row>;
  upsert(values: Record<string, unknown>, options: { onConflict: string }): Query<Row>;
  delete(): Query<Row>;
  maybeSingle(): Promise<{ data: Row | null; error: Error | null }>;
  then<TResult1 = { data: Row[] | null; error: Error | null }, TResult2 = never>(
    onfulfilled?:
      | ((value: { data: Row[] | null; error: Error | null }) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2>;
};
type BudgetClient = {
  from(table: "card_budgets"): {
    select(columns: string): Query;
    upsert(values: Record<string, unknown>, options: { onConflict: string }): Query;
    delete(): Query;
  };
  from(table: "credit_cards"): { select(columns: string): Query<CardRow> };
  from(table: "transactions"): { select(columns: string): Query<TransactionRow> };
};
function budgetClient(supabase: AuthedClient): BudgetClient {
  return supabase as unknown as BudgetClient;
}

export const cardBudgetInputSchema = z.object({
  cardId: z.string().uuid(),
  limitAmount: z.number().finite().positive(),
  period: z.union([z.string(), z.date()]),
});

export function normalizeCardBudgetPeriod(value: string | Date): string {
  const date = typeof value === "string" ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : value;
  if (Number.isNaN(date.getTime())) throw new Error("Período inválido.");
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function nextMonth(periodStart: string): string {
  const date = new Date(`${periodStart}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function toBudget(row: BudgetRow): CardBudget {
  return {
    id: row.id,
    cardId: row.card_id,
    limitAmount: Number(row.limit_amount),
    periodStart: row.period_start,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function summarizeCardBudget(
  budget: CardBudget,
  cardName: string,
  spentAmount: number,
): CardBudgetSummary {
  if (!Number.isFinite(spentAmount) || spentAmount < 0) throw new Error("Consumo inválido.");
  const overAmount = Math.max(spentAmount - budget.limitAmount, 0);
  return {
    ...budget,
    cardName,
    spentAmount,
    remainingAmount: Math.max(budget.limitAmount - spentAmount, 0),
    overAmount,
    percentageUsed: budget.limitAmount ? (spentAmount / budget.limitAmount) * 100 : 0,
  };
}

export async function listCardBudgets(
  supabase: AuthedClient,
  userId: string,
  period: string | Date,
): Promise<CardBudget[]> {
  const { data, error } = await budgetClient(supabase)
    .from("card_budgets")
    .select("id, user_id, card_id, limit_amount, period_start, created_at, updated_at")
    .eq("user_id", userId)
    .eq("period_start", normalizeCardBudgetPeriod(period))
    .order("card_id", { ascending: true });
  if (error) throw error;
  return (data ?? []).map(toBudget);
}

export async function upsertCardBudget(
  supabase: AuthedClient,
  userId: string,
  input: z.infer<typeof cardBudgetInputSchema>,
): Promise<CardBudget> {
  const parsed = cardBudgetInputSchema.parse(input);
  await assertActiveOwnedCreditCard(supabase, userId, parsed.cardId);
  const periodStart = normalizeCardBudgetPeriod(parsed.period);
  const { data, error } = await budgetClient(supabase)
    .from("card_budgets")
    .upsert(
      {
        user_id: userId,
        card_id: parsed.cardId,
        limit_amount: parsed.limitAmount,
        period_start: periodStart,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,card_id,period_start" },
    )
    .select("id, user_id, card_id, limit_amount, period_start, created_at, updated_at")
    .maybeSingle();
  if (error || !data) throw error ?? new Error("Não foi possível salvar o orçamento do cartão.");
  return toBudget(data);
}

export async function deleteCardBudget(
  supabase: AuthedClient,
  userId: string,
  budgetId: string,
): Promise<void> {
  const { error } = await budgetClient(supabase)
    .from("card_budgets")
    .delete()
    .eq("id", budgetId)
    .eq("user_id", userId);
  if (error) throw error;
}

export async function getCardBudgetSummary(
  supabase: AuthedClient,
  userId: string,
  period: string | Date,
): Promise<CardBudgetSummary[]> {
  const periodStart = normalizeCardBudgetPeriod(period);
  const budgets = await listCardBudgets(supabase, userId, periodStart);
  if (!budgets.length) return [];
  const { data: cards, error: cardsError } = await budgetClient(supabase)
    .from("credit_cards")
    .select("id, name, active")
    .eq("user_id", userId);
  if (cardsError) throw cardsError;
  const names = new Map((cards ?? []).map((card) => [card.id, card.name]));
  const { data: transactions, error: transactionError } = await budgetClient(supabase)
    .from("transactions")
    .select("card_id, amount, kind, payment_method, occurred_at")
    .eq("user_id", userId)
    .eq("kind", "expense")
    .eq("payment_method", "credit_card")
    .gte("occurred_at", periodStart)
    .lt("occurred_at", nextMonth(periodStart));
  if (transactionError) throw transactionError;
  const spent = new Map<string, number>();
  for (const row of transactions ?? [])
    if (row.card_id) spent.set(row.card_id, (spent.get(row.card_id) ?? 0) + Number(row.amount));
  return budgets.map((budget) =>
    summarizeCardBudget(
      budget,
      names.get(budget.cardId) ?? "Cartão",
      spent.get(budget.cardId) ?? 0,
    ),
  );
}

export async function getCardSpendByMonth(
  supabase: AuthedClient,
  userId: string,
  period: string | Date,
) {
  const periodStart = normalizeCardBudgetPeriod(period);
  const { data: cards, error: cardsError } = await budgetClient(supabase)
    .from("credit_cards")
    .select("id, name, active")
    .eq("user_id", userId);
  if (cardsError) throw cardsError;
  const { data: transactions, error: transactionError } = await budgetClient(supabase)
    .from("transactions")
    .select("card_id, amount, kind, payment_method, occurred_at")
    .eq("user_id", userId)
    .eq("kind", "expense")
    .eq("payment_method", "credit_card")
    .gte("occurred_at", periodStart)
    .lt("occurred_at", nextMonth(periodStart));
  if (transactionError) throw transactionError;
  const spent = new Map<string, number>();
  for (const row of transactions ?? []) {
    if (row.card_id) spent.set(row.card_id, (spent.get(row.card_id) ?? 0) + Number(row.amount));
  }
  return (cards ?? []).map((card) => ({
    cardId: card.id,
    cardName: card.name,
    spentAmount: spent.get(card.id) ?? 0,
  }));
}

export async function rankCardsBySpend(
  supabase: AuthedClient,
  userId: string,
  period: string | Date,
) {
  const rows = await getCardSpendByMonth(supabase, userId, period);
  return rows.sort((a, b) => b.spentAmount - a.spentAmount || a.cardName.localeCompare(b.cardName));
}

export async function getCardCategorySpend(
  supabase: AuthedClient,
  userId: string,
  cardId: string,
  category: string,
  period: string | Date,
): Promise<number> {
  const periodStart = normalizeCardBudgetPeriod(period);
  const { data, error } = await budgetClient(supabase)
    .from("transactions")
    .select("card_id, amount, kind, payment_method, occurred_at, category")
    .eq("user_id", userId)
    .eq("card_id", cardId)
    .eq("kind", "expense")
    .eq("category", category)
    .gte("occurred_at", periodStart)
    .lt("occurred_at", nextMonth(periodStart));
  if (error) throw error;
  return (data ?? []).reduce((sum, row) => sum + Number(row.amount), 0);
}
