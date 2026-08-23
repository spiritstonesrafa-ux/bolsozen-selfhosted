import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { monthRange } from "@/lib/finance.server";
import { getLocalDateString } from "@/lib/local-date";
import { listCommitments, syncDueCommitments } from "@/lib/commitments.server";
import { getMonthlyClose } from "@/lib/financial-analytics-engine.server";
import { buildKnownProjection } from "@/lib/financial-projection-engine.server";
import type { DashboardMonthlyViewModel } from "@/lib/dashboard.types";
import { getCashBalance } from "@/lib/cash-balance.server";
import { getPayableInvoices, payableInvoiceSummary } from "@/lib/invoice-read-model.server";

function monthLabel(periodStart: string, isPartial: boolean): string {
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(
    new Date(`${periodStart}T12:00:00`),
  );
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} ${isPartial ? "até agora" : "fechado"}`;
}

function previousMonthLabel(periodStart: string): string {
  const start = new Date(`${periodStart}T12:00:00`);
  start.setMonth(start.getMonth() - 1);
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(start);
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

export const getDashboardAnalyticsData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<DashboardMonthlyViewModel> => {
    const { supabase, userId } = context;
    await syncDueCommitments(supabase, userId);

    const period = monthRange();
    const commitments = await listCommitments(supabase);
    const close = await getMonthlyClose(supabase, userId, period, { commitments });
    const projection = buildKnownProjection(commitments, close.summary.balance);
    const [profileResult, goalsResult, cashBalance, invoiceRows] = await Promise.all([
      supabase.from("profiles").select("display_name").eq("id", userId).maybeSingle(),
      supabase
        .from("goals")
        .select("id, title, saved_amount, target_amount, completed")
        .order("created_at", { ascending: false }),
      getCashBalance(supabase, userId),
      getPayableInvoices(supabase, userId),
    ]);
    if (profileResult.error) throw profileResult.error;
    if (goalsResult.error) throw goalsResult.error;
    const invoiceSummary = payableInvoiceSummary(invoiceRows);

    const today = getLocalDateString();
    const todayRows = close.transactions.filter((row) => row.occurred_at === today);
    const recentTransactions = close.transactions.slice(0, 5).map((row) => ({
      id: row.id,
      kind: row.kind,
      amount: Number(row.amount),
      category: row.category,
      description: row.description,
      occurredAt: row.occurred_at,
    }));

    return {
      periodLabel: monthLabel(period.start, close.isPartialPeriod),
      isPartial: close.isPartialPeriod,
      today: {
        income: todayRows
          .filter((row) => row.kind === "income")
          .reduce((sum, row) => sum + Number(row.amount), 0),
        expenses: todayRows
          .filter((row) => row.kind === "expense")
          .reduce((sum, row) => sum + Number(row.amount), 0),
      },
      summary: {
        income: close.summary.incomeTotal,
        expenses: close.summary.expenseTotal,
        balance: close.summary.balance,
        transactionCount: close.summary.transactionCount,
        savingsRate: close.summary.savingsRate,
        financialResult: close.summary.financialResult,
      },
      comparison: {
        income: close.comparison.income,
        expenses: close.comparison.expenses,
        balance: close.comparison.balance,
        previousPeriodLabel: previousMonthLabel(period.start),
      },
      topCategories: close.expenses.topCategories.map((item) => ({
        category: item.category,
        amount: item.amount,
        percentage: item.percentageOfExpenses,
      })),
      budgetHealth: {
        total: close.budgets.totalBudgets,
        normal: close.budgets.normalCount,
        attention: close.budgets.attentionCount,
        exceeded: close.budgets.exceededCount,
      },
      recurring: {
        count: close.recurring.activeRecurringCount,
        monthlyEquivalent: close.recurring.monthlyRecurringEquivalent,
      },
      projection: {
        next7Days: { total: projection.next7Days.total, count: projection.next7Days.count },
        remainingCurrentMonth: {
          total: projection.remainingCurrentMonth.total,
          count: projection.remainingCurrentMonth.count,
        },
        resultAfterKnownCommitments: projection.monthEndKnownProjection.resultAfterKnownCommitments,
      },
      recentTransactions,
      goals: (goalsResult.data ?? []).slice(0, 2).map((goal) => ({
        id: goal.id,
        title: goal.title,
        savedAmount: Number(goal.saved_amount),
        targetAmount: Number(goal.target_amount),
        completed: Boolean(goal.completed),
      })),
      displayName: profileResult.data?.display_name ?? "Amigo",
      cashBalance:
        cashBalance.status === "NOT_CONFIGURED"
          ? cashBalance
          : {
              status: cashBalance.status,
              balance: cashBalance.balance,
              openingBalance: cashBalance.openingBalance,
            },
      invoices: invoiceSummary.invoices,
      payableInvoicesTotal: invoiceSummary.payableTotal,
      invoiceAttentionTotal: invoiceSummary.attentionTotal,
    };
  });
