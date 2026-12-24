import { it, expect, vi, afterEach } from "vitest";
import { parseMoneyInput } from "./format";
import { parseBrlAmount, validateSpecificPayment } from "./card-payment-ui";
import { manualTransactionSchema } from "./manual-transaction";
import {
  analyzeFinancialNumbers,
  extractFinancialAmounts,
  parseFinancialAmount,
} from "./financial-value-parser.server";
import { parseNaturalDate } from "./date-intent-parser.server";
import { makeFinancialChange, getMonthlyClose } from "./financial-analytics-engine.server";
import { formatAnalyticsResponse } from "./financial-analytics-intent.server";
import { getBudgetProgress } from "./financial-budget-engine.server";
import { routeBudgetIntent } from "./financial-budget-intent.server";

afterEach(() => vi.useRealTimers());
it("separa quantidade, valor e intervalo", () => {
  expect(analyzeFinancialNumbers("Paguei por 2 cafés por 15 reais há 3 meses")).toEqual({
    amounts: [15],
    roles: ["quantity", "money", "date"],
  });
  expect(analyzeFinancialNumbers("Comprei iPhone 15 em 8x de 200")).toEqual({
    amounts: [200],
    roles: ["model", "installments", "money"],
  });
});
it("não escolhe outro dia no fim do mês", () => {
  expect(parseNaturalDate("há um mês", new Date("2026-03-31T12:00Z")).kind).toBe("ambiguous");
  expect(parseNaturalDate("há um ano", new Date("2024-02-29T12:00Z")).kind).toBe("ambiguous");
  expect(parseNaturalDate("mês retrasado", new Date("2026-01-02T12:00Z"))).toMatchObject({
    period: { start: "2025-11-01", end: "2025-11-30" },
  });
  expect(parseNaturalDate("ano passado", new Date("2026-01-02T12:00Z"))).toMatchObject({
    period: { start: "2025-01-01", end: "2025-12-31" },
  });
});
it.each([
  ["1.234,56", 1234.56],
  ["R$ 1 234,56", 1234.56],
  ["1.500", 1500],
  ["250.50", 250.5],
  ["2,5", 2.5],
] as const)("interpreta %s de forma consistente no formulário, na fatura e no chat", (raw, n) => {
  expect(parseMoneyInput(raw)).toBe(n);
  expect(parseBrlAmount(raw)).toBe(n);
  expect(parseFinancialAmount(raw)).toBe(n);
});
it.each([
  "12.34,56",
  "1..234,56",
  "1,234.56",
  "1 23,45",
  "1,001",
  "12,3,4",
  "1.2.3",
  "R$ 1.23,45",
  "1  000,00",
])("recusa o valor malformado %s", (raw) => {
  expect(parseMoneyInput(raw)).toBeNaN();
  expect(validateSpecificPayment(raw, 10000).valid).toBe(false);
  expect(parseFinancialAmount(raw)).toBeNaN();
  expect(extractFinancialAmounts("Gastei " + raw + " no Pix")).toEqual([]);
});
it("exige uma chave por lançamento manual", () => {
  const payload = {
    kind: "expense",
    amount: 50,
    description: "Mercado",
    category: "Mercado",
    occurred_at: "2026-12-01",
  };
  expect(manualTransactionSchema.safeParse(payload).success).toBe(false);
  expect(
    manualTransactionSchema.safeParse({ ...payload, operationId: crypto.randomUUID() }).success,
  ).toBe(true);
});
it.each([
  ["anteontem", "2024-02-29"],
  ["há 2 dias", "2024-02-29"],
  ["há três dias", "2024-02-28"],
  ["2 dias atrás", "2024-02-29"],
  ["segunda passada", "2024-02-26"],
])("resolve %s e não conta o intervalo como dinheiro", (raw, date) => {
  const text = "Gastei 30 no Pix " + raw;
  expect(parseNaturalDate(text, new Date("2024-03-02T12:00Z"))).toMatchObject({
    kind: "point",
    date,
  });
  expect(extractFinancialAmounts(text)).toEqual([30]);
});
it("interpreta segunda passada na própria segunda-feira e respeita a virada em São Paulo", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T02:59:59Z"));
  expect(parseNaturalDate("segunda-feira passada")).toMatchObject({ date: "2026-12-14" });
  expect(parseNaturalDate("anteontem")).toMatchObject({ date: "2026-12-19" });
});
it.each([
  [-50, -100, 50],
  [-150, -100, -50],
  [0, -100, 100],
  [50, -100, null],
  [-50, 100, null],
  [50, 0, null],
  [120, 100, 20],
] as const)("calcula a variação para %s com base %s", (current, previous, percentage) => {
  expect(makeFinancialChange(current, previous).percentageChange).toBe(percentage);
});
it("painel, orçamentos e Zen separam gastos e agendamentos com os mesmos limites", async () => {
  vi.useFakeTimers();
  const now = new Date("2026-12-24T15:00Z");
  vi.setSystemTime(now);
  const period = { start: "2026-12-01", end: "2026-12-31" };
  const budget = { id: "b", category: "Mercado", period_start: period.start, limit_amount: 100 };
  const current = [
    { id: "a", kind: "expense", category: "Mercado", amount: 50, occurred_at: "2026-12-24" },
    { id: "b", kind: "expense", category: "Mercado", amount: 60, occurred_at: "2026-12-25" },
  ];
  const db = {
    from(table: string) {
      let start = period.start;
      const q = {
        select: () => q,
        order: () => q,
        eq: () => q,
        gte: (_: string, v: string) => {
          start = v;
          return q;
        },
        lt: () => q,
        limit: () => q,
        maybeSingle: () => ({ data: budget, error: null }),
        then: (fn: (value: unknown) => unknown) => {
          const rows =
            table === "category_budgets"
              ? [budget]
              : start === period.start
                ? current
                : [{ ...current[0], amount: 100, occurred_at: "2026-11-15" }];
          return fn({ data: rows, error: null, count: rows.length });
        },
      };
      return q;
    },
  } as never;
  const page = await getBudgetProgress(db, "u", {
    ...budget,
    periodStart: period.start,
    limitAmount: 100,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  expect(page).toMatchObject({
    spent: 50,
    remaining: 50,
    scheduled: 60,
    projectedRemaining: -10,
    status: "normal",
  });
  const close = await getMonthlyClose(db, "u", period, { now, commitments: [] });
  expect(close.budgets).toMatchObject({ normalCount: 1, exceededCount: 0, projectedOverruns: 1 });
  expect(close.budgets.mostCommittedBudget).toMatchObject({
    spent: 50,
    scheduled: 60,
    projectedRemaining: -10,
  });
  expect(formatAnalyticsResponse(close, { intent: "balance_comparison" })).toMatch(
    /redução do déficit.*50,00.*50%/,
  );
  const reply = await routeBudgetIntent({
    text: "Quanto ainda posso gastar com mercado?",
    supabase: db,
    userId: "u",
  });
  expect(reply?.response).toMatch(/50,00.*60,00.*Excesso previsto de.*10,00/);
  budget.limit_amount = 50;
  expect((await getMonthlyClose(db, "u", period, { commitments: [] })).budgets).toMatchObject({
    reachedCount: 1,
    exceededCount: 0,
    projectedOverruns: 1,
  });
  expect(
    (
      await routeBudgetIntent({
        text: "Quanto ainda posso gastar com mercado?",
        supabase: db,
        userId: "u",
      })
    )?.response,
  ).toMatch(/atingiu o limite.*50,00.*Excesso previsto de.*60,00/);
  budget.limit_amount = 100;
  vi.setSystemTime(new Date("2026-12-25T03:00Z"));
  expect((await getMonthlyClose(db, "u", period, { commitments: [] })).budgets).toMatchObject({
    normalCount: 0,
    exceededCount: 1,
    projectedOverruns: 0,
  });
});
