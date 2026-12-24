import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeFinancialIntent } from "./financial-intent-router.server";

function transaction(
  id: string,
  day: string,
  amount: number,
  payment: string,
  category = "Mercado",
  kind = "expense",
) {
  return { id, occurred_at: day, amount, payment_method: payment, category, kind };
}

const expenses = [
  transaction("1", "2026-12-23", 35, "cash"),
  transaction("2", "2026-12-24", 50, "pix"),
  transaction("3", "2026-12-25", 60, "pix"),
  transaction("4", "2027-01-05", 100, "pix"),
  transaction("5", "2026-12-24", 200, "pix", "Salário", "income"),
];

// Apply actual query predicates so missing date or payment filters change the result.
// No write methods are available in this fixture.
async function ask(text: string, rows = expenses) {
  const supabase = {
    from(table: string) {
      let selected = table === "transactions" ? rows : [];
      const q = {
        select: () => q,
        order: () => q,
        limit: () => q,
        eq: (key: keyof (typeof rows)[number], val: string) => {
          selected = selected.filter((r) => r[key] === val);
          return q;
        },
        gte: (key: "occurred_at", val: string) => {
          selected = selected.filter((r) => r[key] >= val);
          return q;
        },
        lte: (key: "occurred_at", val: string) => {
          selected = selected.filter((r) => r[key] <= val);
          return q;
        },
        then: (resolve: (v: unknown) => unknown) =>
          resolve({ data: selected, count: selected.length, error: null }),
      };
      return q;
    },
  };
  const reply = await routeFinancialIntent({ text, supabase: supabase as never, userId: "u" });
  expect(reply).toMatchObject({ handled: true, skipLLM: true });
  if (!reply.handled) throw new Error("Consulta não resolvida");
  return reply;
}

describe("Consultas financeiras por data e forma de pagamento", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T15:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    "Quanto gastei esta semana?",
    "Quanto gastei com mercado esta semana?",
    "Quanto gastei por categoria esta semana?",
    "Quanto gastei este mês?",
  ])("exclui despesas futuras em %s", async (text) => {
    const result = await ask(text);
    expect(result.action).toBe("query");
    expect(result.response).toContain("85,00");
    expect(result.response).not.toContain("145,00");
  });
  it("só considera as despesas agendadas após a virada em São Paulo", async () => {
    vi.setSystemTime(new Date("2026-12-25T02:59:59Z"));
    expect((await ask("Quanto gastei esta semana?")).response).toContain("85,00");
    vi.setSystemTime(new Date("2026-12-25T03:00:00Z"));
    expect((await ask("Quanto gastei esta semana?")).response).toContain("145,00");
  });
  it.each([
    ["Quanto gastei no Pix este mês?", "50,00"],
    ["Quanto gastei no Pix com mercado este mês?", "50,00"],
    ["Quanto gastei em dinheiro esta semana?", "35,00"],
    ["Quanto gastei no Pix ontem?", "0,00"],
    ["Quanto gastei nos últimos 7 dias no Pix?", "50,00"],
    ["Quanto gastei nos últimos 7 dias em dinheiro?", "35,00"],
  ])("filtra a forma de pagamento em %s", async (text, amount) => {
    expect((await ask(text)).response).toContain("R$\u00a0" + amount);
  });
  it("combina categoria, data e forma de pagamento sem misturar cartões", async () => {
    const rows = [
      ...expenses,
      transaction("6", "2026-12-24", 15, "debit_card"),
      transaction("7", "2026-12-24", 27, "credit_card"),
      transaction("8", "2026-12-24", 10, "debit_card", "Transporte"),
    ];
    expect((await ask("Quanto gastei no débito com mercado hoje?", rows)).response).toContain(
      "15,00",
    );
    expect((await ask("Quanto gastei no crédito este mês?", rows)).response).toContain("27,00");
    expect((await ask("Quanto gastei no débito este mês?", rows)).response).toContain("25,00");
    expect((await ask("Quanto gastei no Pix ou no crédito hoje?", rows)).action).toBe("ambiguous");
  });
  it.each([
    ["Quanto gastei ontem?", "query_expense", "35,00"],
    ["Quanto gastei anteontem?", "query_expense", "0,00"],
    ["Quanto gastei com mercado ontem?", "query_category_expense_total", "35,00"],
    ["Qual é o meu saldo hoje?", "query_balance", "150,00"],
    ["Quanto recebi hoje?", "query_income", "200,00"],
    ["Quanto gastei no dia 23 de dezembro?", "query_expense", "35,00"],
    ["Quanto gastei em dezembro de 2026?", "query_expense", "85,00"],
  ])("resolve %s sem exigir categoria", async (text, intent, amount) => {
    expect(await ask(text)).toMatchObject({
      action: "query",
      intent,
      response: expect.stringContaining("R$\u00a0" + amount),
    });
  });
  it("informa o total agendado para meses futuros sem tratá-los como categorias", async () => {
    expect(await ask("Quanto gastei em janeiro de 2027?")).toMatchObject({
      intent: "query_expense",
      response: expect.stringMatching(/agendadas.*janeiro de 2027.*100,00/),
    });
  });
  it("ainda pede a categoria quando a referência é vaga", async () => {
    expect((await ask("Quanto gastei com isso ontem?")).action).toBe("ambiguous");
  });
});
