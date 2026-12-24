import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { monthRange } from "@/lib/finance.server";
import {
  getBudgetProgress,
  listCategoryBudgets,
  normalizeBudgetPeriod,
  type BudgetStatus,
} from "@/lib/financial-budget-engine.server";

export type BudgetViewModel = {
  id: string;
  category: string;
  limitAmount: number;
  spent: number;
  scheduled: number;
  projectedRemaining: number;
  remaining: number;
  percentageUsed: number;
  status: BudgetStatus;
  periodStart: string;
};

export type BudgetsPageData = {
  periodStart: string;
  budgets: BudgetViewModel[];
  summary: { total: number; attention: number; reached: number; exceeded: number };
};

export const getBudgetsPageData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<BudgetsPageData> => {
    const { supabase, userId } = context;
    const periodStart = normalizeBudgetPeriod(monthRange().start);
    const budgets = await listCategoryBudgets(supabase, userId, periodStart);
    const progress = await Promise.all(
      budgets.map((budget) => getBudgetProgress(supabase, userId, budget)),
    );
    const viewModels = progress.map(({ budget, ...values }) => ({
      id: budget.id,
      category: budget.category,
      limitAmount: budget.limitAmount,
      periodStart: budget.periodStart,
      ...values,
    }));
    return {
      periodStart,
      budgets: viewModels,
      summary: {
        total: viewModels.length,
        attention: viewModels.filter((budget) => budget.status === "attention").length,
        reached: viewModels.filter((budget) => budget.status === "reached").length,
        exceeded: viewModels.filter((budget) => budget.status === "exceeded").length,
      },
    };
  });
