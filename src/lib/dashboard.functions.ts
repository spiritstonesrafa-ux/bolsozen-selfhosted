import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { monthRange } from "@/lib/finance.server";
import { getLocalDateString } from "@/lib/local-date";
import { syncDueCommitments } from "@/lib/commitments.server";
import { getMonthlyClose } from "@/lib/financial-analytics-engine.server";
import { buildKnownProjection } from "@/lib/financial-projection-engine.server";
import type { DashboardMonthlyViewModel } from "@/lib/dashboard.types";
import { getCashBalance } from "@/lib/cash-balance.server";
import { getPayableInvoices, payableInvoiceSummary } from "@/lib/invoice-read-model.server";

function monthPeriodFromParam(monthParam?: string): { start: string; end: string } {
  if (!monthParam) return monthRange();
  const [yearStr, monthStr] = monthParam.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${monthParam}-01`,
    end: `${monthParam}-${String(last).padStart(2, "0")}`,
  };
}

function monthLabel(periodStart: string, isPartial: boolean): string {
  const date = new Date(`${periodStart}T12:00:00`);
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(date);
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} · ${isPartial ? "até agora" : "fechado"}`;
}

function previousMonthLabel(periodStart: string): string {
  const start = new Date(`${periodStart}T12:00:00`);
  start.setMonth(start.getMonth() - 1);
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(start);
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
}

export const getDashboardAnalyticsData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional(),
      })
      .optional()
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<DashboardMonthlyViewModel> => {
    const { supabase, userId } = context;
    const { rows: commitments } = await syncDueCommitments(supabase, userId);

    const period = monthPeriodFromParam(data?.month);

    const close = await getMonthlyClose(supabase, userId, period, { commitments });
    const projection = close.isPartialPeriod
      ? buildKnownProjection(commitments, close.summary.balance, {
          recordedCharges: close.recordedCharges,
          scheduledBalance: close.scheduled.balance,
        })
      : null;
    const [profileResult, goalsResult, cashBalance, invoiceRows] = await Promise.all([
      supabase.from("profiles").select("display_name").eq("id", userId).maybeSingle(),
      supabase
        .from("goals")
        .select("id, title, saved_amount, target_amount, completed")
        .order("created_at", { ascending: false })
        .limit(2),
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
      invoicePaymentsEnabled: process.env["PARTIAL_SETTLEMENT_SCHEMA_ENABLED"] === "true",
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
      fullComparison: close.fullComparison,
      previousThrough: close.previousThrough,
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
        projectedOverruns: close.budgets.projectedOverruns,
        normal: close.budgets.normalCount,
        attention: close.budgets.attentionCount,
        reached: close.budgets.reachedCount,
        exceeded: close.budgets.exceededCount,
      },
      recurring: {
        count: close.recurring.activeRecurringCount,
        monthlyEquivalent: close.recurring.monthlyRecurringEquivalent,
      },
      projection: projection
        ? {
            scheduled: {
              income: close.scheduled.incomeTotal,
              expenses: close.scheduled.expenseTotal,
              count: close.scheduled.transactionCount,
            },
            next7Days: { total: projection.next7Days.total, count: projection.next7Days.count },
            remainingCurrentMonth: {
              total: projection.remainingCurrentMonth.total,
              count: projection.remainingCurrentMonth.count,
            },
            resultAfterKnownCommitments:
              projection.monthEndKnownProjection.resultAfterKnownCommitments,
          }
        : null,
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
