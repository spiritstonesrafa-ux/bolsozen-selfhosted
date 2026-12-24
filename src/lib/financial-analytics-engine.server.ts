import { readAllById } from "./read-pages.server";
import type { AuthedClient } from "@/lib/finance.server";
import {
  civilDayDistance,
  getLocalDateString,
  localMonthRange,
  shiftCivilDate,
  shiftCivilDateByMonths,
} from "@/lib/local-date";
import {
  progressFromExpenses,
  listCategoryBudgets,
  mostCommittedProgress,
  type BudgetProgress,
} from "@/lib/financial-budget-engine.server";
import { listCommitments, monthlyEquivalent, type CommitmentRow } from "@/lib/commitments.server";

export type AnalyticsPeriod = {
  start: string;
  end: string;
  label?: string;
};

export type AnalyticsTransaction = {
  id: string;
  kind: "income" | "expense";
  amount: number | string;
  category: string;
  description: string | null;
  occurred_at: string;
  commitment_id?: string | null;
};

export type FinancialResult = "surplus" | "deficit" | "balanced";
export type ChangeDirection = "increase" | "decrease" | "unchanged";

export type FinancialSummary = {
  incomeTotal: number;
  expenseTotal: number;
  balance: number;
  transactionCount: number;
  expenseTransactionCount: number;
  incomeTransactionCount: number;
  savingsRate: number | null;
  financialResult: FinancialResult;
};

export type CategoryBreakdown = {
  category: string;
  amount: number;
  percentageOfExpenses: number;
  count: number;
};

export type LargestExpense = {
  id: string;
  description: string | null;
  category: string;
  amount: number;
  occurredAt: string;
} | null;

export type FinancialChange = {
  current: number;
  previous: number;
  absoluteChange: number;
  percentageChange: number | null;
  direction: ChangeDirection;
};

export type BudgetHealth = {
  totalBudgets: number;
  normalCount: number;
  attentionCount: number;
  reachedCount: number;
  exceededCount: number;
  projectedOverruns: number;
  mostCommittedBudget: BudgetProgress | null;
};

export type MonthlyClose = {
  period: AnalyticsPeriod;
  isPartialPeriod: boolean;
  transactions: AnalyticsTransaction[];
  summary: FinancialSummary;
  scheduled: FinancialSummary;
  recordedCharges: string[];
  previousThrough: string;
  fullComparison: MonthlyClose["comparison"];
  comparison: {
    income: FinancialChange;
    expenses: FinancialChange;
    balance: FinancialChange;
    currentIsPartial: boolean;
  };
  expenses: {
    largest: LargestExpense;
    categoryBreakdown: CategoryBreakdown[];
    topCategories: CategoryBreakdown[];
    averageDailyExpense: number | null;
  };
  budgets: BudgetHealth;
  recurring: {
    activeRecurringCount: number;
    monthlyRecurringEquivalent: number;
    recurringCommitmentRatio: number | null;
  };
};

export function financialResultFor(balance: number): FinancialResult {
  return balance > 0 ? "surplus" : balance < 0 ? "deficit" : "balanced";
}

export function percentageChange(current: number, previous: number): number | null {
  // A change of sign has no useful percentage baseline. For a deficit,
  // measure improvement against its magnitude so the direction stays consistent.
  return previous === 0 || current * previous < 0
    ? null
    : ((current - previous) / Math.abs(previous)) * 100;
}

export function changeDirection(current: number, previous: number): ChangeDirection {
  if (current > previous) return "increase";
  if (current < previous) return "decrease";
  return "unchanged";
}

export function makeFinancialChange(current: number, previous: number): FinancialChange {
  return {
    current,
    previous,
    absoluteChange: Math.round((current - previous) * 100) / 100,
    percentageChange: percentageChange(current, previous),
    direction: changeDirection(current, previous),
  };
}

export function calculateFinancialSummary(rows: AnalyticsTransaction[]): FinancialSummary {
  const incomeRows = rows.filter((row) => row.kind === "income");
  const expenseRows = rows.filter((row) => row.kind === "expense");
  const incomeTotal =
    incomeRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100;
  const expenseTotal =
    expenseRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100;
  const balance = Math.round((incomeTotal - expenseTotal) * 100) / 100;
  return {
    incomeTotal,
    expenseTotal,
    balance,
    transactionCount: rows.length,
    expenseTransactionCount: expenseRows.length,
    incomeTransactionCount: incomeRows.length,
    savingsRate: incomeTotal > 0 ? (balance / incomeTotal) * 100 : null,
    financialResult: financialResultFor(balance),
  };
}

export function calculateCategoryBreakdown(rows: AnalyticsTransaction[]): CategoryBreakdown[] {
  const expenses = rows.filter((row) => row.kind === "expense");
  const total = expenses.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100;
  const grouped = new Map<string, { amount: number; count: number }>();
  for (const row of expenses) {
    const current = grouped.get(row.category) ?? { amount: 0, count: 0 };
    current.amount = Math.round((current.amount + Number(row.amount)) * 100) / 100;
    current.count += 1;
    grouped.set(row.category, current);
  }
  return [...grouped.entries()]
    .map(([category, values]) => ({
      category,
      amount: values.amount,
      percentageOfExpenses: total > 0 ? (values.amount / total) * 100 : 0,
      count: values.count,
    }))
    .sort(
      (left, right) => right.amount - left.amount || left.category.localeCompare(right.category),
    );
}

export function topExpenseCategories(rows: AnalyticsTransaction[], limit = 3): CategoryBreakdown[] {
  return calculateCategoryBreakdown(rows).slice(0, Math.max(0, limit));
}

export function largestExpenseFromRows(rows: AnalyticsTransaction[]): LargestExpense {
  const largest = rows
    .filter((row) => row.kind === "expense")
    .sort((left, right) => Number(right.amount) - Number(left.amount))[0];
  return largest
    ? {
        id: largest.id,
        description: largest.description,
        category: largest.category,
        amount: Number(largest.amount),
        occurredAt: largest.occurred_at,
      }
    : null;
}

export function budgetHealthFromProgress(progress: BudgetProgress[]): BudgetHealth {
  return {
    totalBudgets: progress.length,
    projectedOverruns: progress.filter((p) => p.remaining >= 0 && p.projectedRemaining < 0).length,
    normalCount: progress.filter((item) => item.status === "normal").length,
    attentionCount: progress.filter((item) => item.status === "attention").length,
    reachedCount: progress.filter((item) => item.status === "reached").length,
    exceededCount: progress.filter((item) => item.status === "exceeded").length,
    mostCommittedBudget: mostCommittedProgress(progress),
  };
}

export function recurringSummaryFromRows(rows: CommitmentRow[]) {
  const activeRecurring = rows.filter(
    (row) =>
      row.active &&
      row.auto_generate &&
      row.commitment_type === "recurring" &&
      row.transaction_kind === "expense",
  );
  return {
    activeRecurringCount: activeRecurring.length,
    monthlyRecurringEquivalent: activeRecurring.reduce(
      (sum, row) => sum + monthlyEquivalent(row),
      0,
    ),
  };
}

export function averageDailyExpense(
  expenseTotal: number,
  period: AnalyticsPeriod,
  now = new Date(),
): number | null {
  const today = getLocalDateString(now);
  if (today < period.start) return null;
  const isCurrent = today >= period.start && today <= period.end;
  const denominator = isCurrent
    ? Math.max(1, civilDayDistance(period.start, today) + 1)
    : Math.max(1, civilDayDistance(period.start, period.end) + 1);
  return expenseTotal / denominator;
}

function isCurrentPeriod(period: AnalyticsPeriod, now: Date): boolean {
  return period.start === localMonthRange(now).start;
}

function previousPeriod(period: AnalyticsPeriod): AnalyticsPeriod {
  return {
    start: shiftCivilDateByMonths(period.start, -1, 1),
    end: shiftCivilDate(period.start, -1),
    label: "mês anterior",
  };
}

async function loadTransactions(
  supabase: AuthedClient,
  period: AnalyticsPeriod,
): Promise<AnalyticsTransaction[]> {
  const endExclusiveISO = shiftCivilDate(period.end, 1);
  const rows = await readAllById((after) => {
    const query = supabase
      .from("transactions")
      .select("id, kind, amount, category, description, occurred_at, commitment_id", {
        count: "exact",
      })
      .gte("occurred_at", period.start)
      .lt("occurred_at", endExclusiveISO)
      .order("id")
      .limit(1000);
    return after ? query.gt("id", after) : query;
  });
  return rows.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)) as AnalyticsTransaction[];
}

export async function getMonthlyActivity(
  supabase: AuthedClient,
  period: AnalyticsPeriod,
  now = new Date(),
) {
  const all = await loadTransactions(supabase, period);
  const cutoff = isCurrentPeriod(period, now) ? getLocalDateString(now) : period.end;
  const rows = all.filter((row) => row.occurred_at <= cutoff);
  const scheduled = calculateFinancialSummary(all.filter((row) => row.occurred_at > cutoff));
  const recordedCharges = all.flatMap((row) =>
    row.commitment_id ? [row.commitment_id + "/" + row.occurred_at] : [],
  );
  return { rows, all, summary: calculateFinancialSummary(rows), scheduled, recordedCharges };
}

export async function getMonthlyFinancialSummary(
  supabase: AuthedClient,
  period: AnalyticsPeriod,
  now = new Date(),
) {
  return (await getMonthlyActivity(supabase, period, now)).summary;
}

function comparisons(
  current: FinancialSummary,
  prior: AnalyticsTransaction[],
  period: AnalyticsPeriod,
  now: Date,
) {
  const currentIsPartial = isCurrentPeriod(period, now);
  const previousThrough = currentIsPartial
    ? shiftCivilDateByMonths(getLocalDateString(now), -1)
    : previousPeriod(period).end;
  function compare(rows: AnalyticsTransaction[]) {
    const previous = calculateFinancialSummary(rows);
    return {
      income: makeFinancialChange(current.incomeTotal, previous.incomeTotal),
      expenses: makeFinancialChange(current.expenseTotal, previous.expenseTotal),
      balance: makeFinancialChange(current.balance, previous.balance),
      currentIsPartial,
    };
  }
  const fullComparison = compare(prior);
  return {
    previousThrough,
    fullComparison,
    comparison: currentIsPartial
      ? compare(prior.filter((row) => row.occurred_at <= previousThrough))
      : fullComparison,
  };
}

export async function compareMonthlyFinancials(
  supabase: AuthedClient,
  period: AnalyticsPeriod,
  now = new Date(),
) {
  const [current, prior] = await Promise.all([
    getMonthlyFinancialSummary(supabase, period, now),
    loadTransactions(supabase, previousPeriod(period)),
  ]);
  return comparisons(current, prior, period, now).comparison;
}

export async function getMonthlyBudgetHealth(
  supabase: AuthedClient,
  userId: string,
  period: AnalyticsPeriod,
  rows?: AnalyticsTransaction[],
  now = new Date(),
): Promise<BudgetHealth> {
  const budgets = await listCategoryBudgets(supabase, userId, period.start);
  const transactions = rows ?? (await loadTransactions(supabase, period));
  const byCategory = new Map<string, AnalyticsTransaction[]>();
  for (const tx of transactions) {
    if (tx.kind !== "expense") continue;
    const group = byCategory.get(tx.category) ?? [];
    group.push(tx);
    byCategory.set(tx.category, group);
  }
  const today = getLocalDateString(now);
  return budgetHealthFromProgress(
    budgets.map((b) => progressFromExpenses(b, byCategory.get(b.category) ?? [], today)),
  );
}

export async function getMonthlyClose(
  supabase: AuthedClient,
  userId: string,
  period: AnalyticsPeriod,
  options: { now?: Date; topCategoryLimit?: number; commitments?: CommitmentRow[] } = {},
): Promise<MonthlyClose> {
  const now = options.now ?? new Date();
  const previous = previousPeriod(period);
  const currentPeriod = getMonthlyActivity(supabase, period, now);
  const [current, prior, budgets, commitments] = await Promise.all([
    currentPeriod,
    loadTransactions(supabase, previous),
    currentPeriod.then(({ all }) => getMonthlyBudgetHealth(supabase, userId, period, all, now)),
    options.commitments ?? listCommitments(supabase),
  ]);
  const recurring = recurringSummaryFromRows(commitments);
  return {
    period,
    isPartialPeriod: isCurrentPeriod(period, now),
    transactions: current.rows,
    summary: current.summary,
    scheduled: current.scheduled,
    recordedCharges: current.recordedCharges,
    ...comparisons(current.summary, prior, period, now),
    expenses: {
      largest: largestExpenseFromRows(current.rows),
      categoryBreakdown: calculateCategoryBreakdown(current.rows),
      topCategories: topExpenseCategories(current.rows, options.topCategoryLimit ?? 3),
      averageDailyExpense: averageDailyExpense(current.summary.expenseTotal, period, now),
    },
    budgets,
    recurring: {
      ...recurring,
      recurringCommitmentRatio:
        current.summary.incomeTotal > 0
          ? (recurring.monthlyRecurringEquivalent / current.summary.incomeTotal) * 100
          : null,
    },
  };
}
