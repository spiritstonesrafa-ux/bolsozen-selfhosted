import { expect, it, vi } from "vitest";
import { getMonthlyClose } from "./financial-analytics-engine.server";
import { formatAnalyticsResponse, routeAnalyticsIntent } from "./financial-analytics-intent.server";
import { createChatTools } from "./chat-tools.server";
import {
  routeFinancialIntent,
  isFinancialQuery,
  parseInstallment,
} from "./financial-intent-router.server";
import { isFinancialQuery as query } from "./financial-query-router.server";
import { extractFinancialAmount } from "./financial-value-parser.server";
import { syncDueCommitments } from "./commitments.server";
function database() {
  const rows = [
    ["2026-11-10", 10],
    ["2026-11-30", 50],
    ["2026-12-03", 20],
    ["2026-12-25", 80],
    ["2026-12-26", 200],
  ] as const;
  const from = vi.fn((table: string) => {
    let selected = table === "transactions" ? [...rows] : [];
    const q = {
      select: () => q,
      eq: () => q,
      order: () => q,
      lte: () => q,
      gte: (_: string, d: string) => {
        selected = selected.filter(([day]) => day >= d);
        return q;
      },
      lt: (_: string, d: string) => {
        selected = selected.filter(([day]) => day < d);
        return q;
      },
      limit: () => q,
      then: (fn: (x: unknown) => unknown) =>
        fn({
          error: null,
          count: selected.length,
          data: selected.map(([occurred_at, amount]) => ({
            id: occurred_at,
            kind: amount === 200 ? "income" : "expense",
            amount,
            occurred_at,
            category: amount === 80 ? "Transporte" : "Outros",
          })),
        }),
    };
    return q;
  });
  return { from, db: { from } as never };
}
const dec = { start: "2026-12-01", end: "2026-12-31" };
const now = new Date("2026-12-11T02:59:59Z");
it("usa o dia civil para o realizado, o ranking, a média e os recentes", async () => {
  const close = await getMonthlyClose(database().db, "u", dec, { now, commitments: [] });
  expect(close.summary).toMatchObject({
    expenseTotal: 20,
    incomeTotal: 0,
    balance: -20,
    transactionCount: 1,
  });
  expect(close.transactions.map((t) => t.occurred_at)).toEqual(["2026-12-03"]);
  expect(close.expenses.averageDailyExpense).toBe(2);
  expect(close.expenses.topCategories.map((c) => c.category)).toEqual(["Outros"]);
  expect(close.scheduled).toMatchObject({ incomeTotal: 200, expenseTotal: 80, balance: 120 });
});
it("compara dias equivalentes e oferece o mês anterior inteiro sem reler o histórico", async () => {
  const { db, from } = database();
  const close = await getMonthlyClose(db, "u", dec, { now, commitments: [] });
  expect(close.comparison.expenses.previous).toBe(10);
  expect(close.fullComparison.expenses.previous).toBe(60);
  expect(formatAnalyticsResponse(close, { intent: "monthly_comparison" })).toContain(
    "até o dia 10",
  );
  expect(from.mock.calls.filter(([t]) => t === "transactions")).toHaveLength(2);
});
it.each([
  ["2024", "29"],
  ["2025", "28"],
])("limita o dia à duração de fevereiro de %s", async (year, end) => {
  const close = await getMonthlyClose(
    database().db,
    "u",
    { start: year + "-03-01", end: year + "-03-31" },
    { now: new Date(year + "-03-30T14:00Z"), commitments: [] },
  );
  expect(close.previousThrough).toBe(year + "-02-" + end);
});
it("o chat não trata o mês em andamento como futuro nem inclui despesas agendadas", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(now);
    const answer = await routeAnalyticsIntent({
      text: "Resumo de dezembro de 2026",
      userId: "u",
      supabase: database().db,
    });
    expect(answer?.response).toContain("20,00");
    expect(answer?.response).not.toContain("100,00");
    const past = await routeAnalyticsIntent({
      text: "Quantas movimentações fiz no mês passado?",
      userId: "u",
      supabase: database().db,
    });
    expect(past?.response).toContain("2 movimentações");
  } finally {
    vi.useRealTimers();
  }
});
it("mantém períodos fechados completos", async () => {
  const close = await getMonthlyClose(database().db, "u", dec, {
    now: new Date("2027-01-03T12:00Z"),
    commitments: [],
  });
  expect(close.comparison.expenses).toMatchObject({ previous: 60, current: 100 });
  expect(close.scheduled.transactionCount).toBe(0);
});
it("mantém a análise de parcelas, datas e consultas no roteador público", async () => {
  expect(isFinancialQuery).toBe(query);
  expect(parseInstallment("Comprei em 3x de 1,5 mil")?.amount).toBe(1500);
  expect(extractFinancialAmount("Paguei 2,5 mil em 05/08")).toBe(2500);
  const r = await routeFinancialIntent({
    text: "Quanto gastei nos últimos 7 dias?",
    userId: "u",
    supabase: database().db,
  });
  expect(r).toMatchObject({ handled: true, skipLLM: true });
});
it("isola as ferramentas do chat por usuário", async () => {
  const insert = vi.fn().mockResolvedValue({ error: null });
  for (const id of ["a", "b"]) {
    const tools = createChatTools({ from: () => ({ insert }) } as never, { id }, [], id);
    await tools.criar_meta.execute!(
      { title: "Reserva", target_amount: 500 },
      { toolCallId: id, messages: [], context: {} as never },
    );
  }
  expect(insert.mock.calls.map(([row]) => row.user_id)).toEqual(["a", "b"]);
});
it("reutiliza a leitura da agenda quando não houve mudança", async () => {
  const { db, from } = database();
  expect((await syncDueCommitments(db, "u")).rows).toEqual([]);
  expect(from.mock.calls).toEqual([["commitments"]]);
});
