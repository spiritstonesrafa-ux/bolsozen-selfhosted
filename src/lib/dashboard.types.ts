import type { ChangeDirection, FinancialResult } from "@/lib/financial-analytics-engine.server";

export type DashboardChangeViewModel = {
  current: number;
  previous: number;
  absoluteChange: number;
  percentageChange: number | null;
  direction: ChangeDirection;
};

export type DashboardMonthlyViewModel = {
  invoicePaymentsEnabled: boolean;
  periodLabel: string;
  isPartial: boolean;
  today: {
    income: number;
    expenses: number;
  };
  summary: {
    income: number;
    expenses: number;
    balance: number;
    transactionCount: number;
    savingsRate: number | null;
    financialResult: FinancialResult;
  };
  previousThrough: string;
  fullComparison: Omit<DashboardMonthlyViewModel["comparison"], "previousPeriodLabel">;
  comparison: {
    income: DashboardChangeViewModel;
    expenses: DashboardChangeViewModel;
    balance: DashboardChangeViewModel;
    previousPeriodLabel: string;
  };
  topCategories: Array<{
    category: string;
    amount: number;
    percentage: number;
  }>;
  budgetHealth: {
    projectedOverruns: number;
    total: number;
    normal: number;
    attention: number;
    reached: number;
    exceeded: number;
  };
  recurring: {
    count: number;
    monthlyEquivalent: number;
  };
  projection: null | {
    scheduled: { income: number; expenses: number; count: number };
    next7Days: { total: number; count: number };
    remainingCurrentMonth: { total: number; count: number };
    resultAfterKnownCommitments: number;
  };
  recentTransactions: Array<{
    id: string;
    kind: "income" | "expense";
    amount: number;
    category: string;
    description: string | null;
    occurredAt: string;
  }>;
  goals: Array<{
    id: string;
    title: string;
    savedAmount: number;
    targetAmount: number;
    completed: boolean;
  }>;
  displayName: string;
  cashBalance:
    { status: "NOT_CONFIGURED" } | { status: "READY"; balance: number; openingBalance: number };
  invoices: Array<{
    cardId: string;
    cardName: string;
    cardActive: boolean;
    overdue: boolean;
    billingDueDate: string;
    grossAmount: number;
    paidAmount: number;
    remainingAmount: number;
    overpaidAmount: number;
    status: "UNPAID" | "PARTIALLY_PAID" | "PAID" | "ADJUSTMENT_REQUIRED" | "EMPTY";
    transactionCount: number;
  }>;
  payableInvoicesTotal: number;
  invoiceAttentionTotal: number;
};
