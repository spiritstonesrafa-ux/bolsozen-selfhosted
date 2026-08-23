import { describe, expect, it } from "vitest";
import { normalizeCardBudgetPeriod, summarizeCardBudget } from "@/lib/card-budget-engine.server";

describe("card budget domain", () => {
  const budget = {
    id: "budget",
    cardId: "card",
    limitAmount: 1500,
    periodStart: "2026-08-01",
    createdAt: "2026-08-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
  };

  it("normalizes any date in a month to its first day", () => {
    expect(normalizeCardBudgetPeriod("2026-08-16")).toBe("2026-08-01");
  });

  it("sums current installment amount, not total purchase amount", () => {
    const summary = summarizeCardBudget(budget, "Nubank", 200);
    expect(summary.spentAmount).toBe(200);
    expect(summary.remainingAmount).toBe(1300);
    expect(summary.percentageUsed).toBeCloseTo(13.333, 2);
  });

  it("retains over-budget information while clamping remaining", () => {
    const summary = summarizeCardBudget(budget, "Nubank", 1800);
    expect(summary.remainingAmount).toBe(0);
    expect(summary.overAmount).toBe(300);
  });
});
