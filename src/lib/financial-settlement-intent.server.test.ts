import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  routeSettlementIntent,
  settlementMetadata,
  type ConversationMessage,
} from "@/lib/financial-settlement-intent.server";

const card = {
  id: "00000000-0000-0000-0000-000000000001",
  name: "XP",
  active: true,
  closingDay: 20,
  dueDay: 28,
  createdAt: "",
  updatedAt: "",
};

function mockSupabase() {
  const settlements: Array<Record<string, unknown>> = [];
  const queries: string[] = [];
  const inserts: string[] = [];
  const transactions = [
    { billing_due_date: "2026-08-28", amount: 166.67, card_id: card.id },
    { billing_due_date: "2026-09-28", amount: 45, card_id: card.id },
  ];
  const rowForCard = {
    id: card.id,
    user_id: "user-1",
    name: card.name,
    active: card.active,
    closing_day: card.closingDay,
    due_day: card.dueDay,
    created_at: "",
    updated_at: "",
  };
  const supabase = {
    from(table: string) {
      queries.push(table);
      const filters = new Map<string, unknown>();
      let inserted: Record<string, unknown> | null = null;
      const chain: Record<string, (...args: never[]) => unknown> = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          filters.set(column, value);
          return chain;
        },
        not: () => chain,
        order: () => chain,
        range: () => chain,
        maybeSingle: () => {
          if (table === "credit_cards") return Promise.resolve({ data: rowForCard, error: null });
          if (table === "cash_balance_settings")
            return Promise.resolve({ data: null, error: null });
          if (inserted) {
            const row = {
              id: `settlement-${settlements.length + 1}`,
              user_id: "user-1",
              ...inserted,
              created_at: "2026-08-17T12:00:00.000Z",
              updated_at: "2026-08-17T12:00:00.000Z",
            };
            settlements.push(row);
            inserted = null;
            return Promise.resolve({ data: row, error: null });
          }
          const found = settlements.find(
            (row) =>
              row["card_id"] === filters.get("card_id") &&
              row["billing_due_date"] === filters.get("billing_due_date"),
          );
          return Promise.resolve({ data: found ?? null, error: null });
        },
        insert: (value: Record<string, unknown>) => {
          inserts.push(table);
          inserted = value;
          return chain;
        },
        then: (resolve: (value: unknown) => unknown) => {
          if (inserted) {
            const row = {
              id: `settlement-${settlements.length + 1}`,
              user_id: "user-1",
              ...inserted,
              created_at: "2026-08-17T12:00:00.000Z",
              updated_at: "2026-08-17T12:00:00.000Z",
            };
            settlements.push(row);
            inserted = null;
            return Promise.resolve(resolve({ data: row, error: null }));
          }
          if (table === "credit_cards")
            return Promise.resolve(resolve({ data: [rowForCard], error: null }));
          if (table === "card_settlements") {
            const rows = settlements.filter(
              (row) =>
                row["card_id"] === filters.get("card_id") &&
                row["billing_due_date"] === filters.get("billing_due_date"),
            );
            return Promise.resolve(resolve({ data: rows, error: null }));
          }
          const rows = transactions.filter((row) => {
            const due = filters.get("billing_due_date");
            const cardId = filters.get("card_id");
            return (
              (due === undefined || row.billing_due_date === due) &&
              (cardId === undefined || row.card_id === cardId)
            );
          });
          return Promise.resolve(resolve({ data: rows, error: null }));
        },
      };
      return chain;
    },
    rpc: async (_name: string, args: Record<string, unknown>) => {
      queries.push(_name);
      if (_name === "invoice_balances")
        return {
          data: transactions.map((t) => ({
            card_id: t.card_id,
            name: card.name,
            active: true,
            due: t.billing_due_date,
            gross: Number(t.amount.toFixed(2)),
            paid: 0,
            quantity: 1,
          })),
          error: null,
        };
      inserts.push("rpc");
      const amount = args["p_mode"] === "REMAINING" ? 166.67 : Number(args["p_requested_amount"]);
      settlements.push({
        id: `settlement-${settlements.length + 1}`,
        user_id: "user-1",
        card_id: card.id,
        billing_due_date: "2026-08-28",
        amount,
      });
      return {
        data: {
          settlementId: settlements.at(-1)?.["id"],
          acceptedAmount: amount,
          gross: 166.67,
          paid: amount,
          remaining: Math.max(166.67 - amount, 0),
          overpaid: 0,
          status: amount === 166.67 ? "PAID" : "PARTIALLY_PAID",
          idempotentReplay: false,
        },
        error: null,
      };
    },
  };
  return { supabase: supabase as never, inserts, settlements, transactions, queries };
}

describe("Zen invoice settlement intent", () => {
  beforeEach(() => {
    vi.stubEnv("PARTIAL_SETTLEMENT_SCHEMA_ENABLED", "true");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-17T12:00:00.000Z"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });
  it("resolve uma fatura em um único agregado mesmo com muitos vencimentos", async () => {
    const mock = mockSupabase();
    for (let year = 2027; year < 2127; year++)
      mock.transactions.push({ billing_due_date: year + "-08-28", amount: 100, card_id: card.id });
    const result = await routeSettlementIntent({
      supabase: mock.supabase,
      userId: "user-1",
      text: "Paguei a fatura do XP de agosto de 2026",
    });
    expect(result?.action).toBe("confirmation");
    expect(mock.queries).toEqual(["credit_cards", "invoice_balances"]);
  });
  async function offer(text = "Paguei a fatura do XP de agosto") {
    const mock = mockSupabase();
    const args = { supabase: mock.supabase, userId: "user-1" };
    const first = await routeSettlementIntent({ ...args, text });
    expect(first?.action).toBe("confirmation");
    const conversation: ConversationMessage[] = [
      { role: "user", text },
      { role: "assistant", text: first!.response, metadata: settlementMetadata(first!) },
    ];
    const confirm = (extra: ConversationMessage[] = []) =>
      routeSettlementIntent({
        ...args,
        text: "sim",
        conversation: [...conversation, ...extra, { role: "user", text: "sim" }],
      });
    return { mock, confirm, first };
  }
  it.each([50, -50])("pede nova confirmação após mudança de %s no saldo", async (delta) => {
    const { mock, confirm } = await offer();
    mock.transactions[0]!.amount += delta;
    expect(await confirm()).toMatchObject({
      action: "clarification",
      response: expect.stringMatching(/saldo restante mudou/),
    });
    expect(mock.inserts).toEqual([]);
  });
  it("confirma a quitação somente com o valor e a chave exibidos", async () => {
    const { mock, confirm, first } = await offer();
    const rpc = vi.spyOn(mock.supabase as { rpc: (name: string, args: unknown) => unknown }, "rpc");
    expect(await confirm()).toMatchObject({ action: "write" });
    expect(rpc).toHaveBeenCalledWith(
      "record_card_invoice_payment",
      expect.objectContaining({
        p_mode: "REMAINING",
        p_expected_remaining: 166.67,
        p_idempotency_key: first!.data.idempotencyKey,
      }),
    );
  });
  it.each([
    "Recebi 500 reais",
    "Crie uma meta para viagem",
    "Quanto gastei?",
    "não",
    "Paguei 30 da fatura do XP de setembro",
  ])("não reutiliza confirmação anterior após %s", async (text) => {
    const { mock, confirm } = await offer("Paguei 20 da fatura XP de agosto");
    await confirm([
      { role: "user", text },
      { role: "assistant", text: "Resposta do Zen." },
    ]);
    expect(mock.inserts).toEqual([]);
    await confirm([{ role: "user", text }]);
    expect(mock.inserts).toEqual([]);
  });
  it("expira a confirmação após dez minutos", async () => {
    const { mock, confirm } = await offer();
    vi.advanceTimersByTime(600001);
    expect(await confirm()).toMatchObject({ action: "clarification" });
    expect(mock.inserts).toEqual([]);
  });
  it("separa valor e ano e conserva a quantia na confirmação", async () => {
    const { mock, first, confirm } = await offer("Paguei 50 da fatura XP de agosto de 2026");
    expect(first?.data).toMatchObject({ mode: "SPECIFIC_AMOUNT", requestedAmount: 50 });
    expect(await confirm()).toMatchObject({ action: "write" });
    expect(mock.settlements[0]).toMatchObject({ amount: 50 });
  });
  it.each([
    "Paguei parte da fatura XP de agosto",
    "Paguei 50 da fatura do Nubank de agosto",
    "Paguei 50 da fatura do XPay de agosto",
    "Paguei 50 da fatura do XP de 28/08/2025",
    "Paguei 50 da fatura do XP de agosto de 2025",
    "Paguei 20 e 30 da fatura XP de agosto",
  ])("não oferece outra fatura nem quitação indevida em %s", async (text) => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({ text, supabase: mock.supabase, userId: "user-1" });
    expect(result?.action).toMatch(/clarification|query/);
    expect(result?.data.idempotencyKey).toBeUndefined();
    expect(mock.inserts).toEqual([]);
  });
  it("includes outstanding invoices from before tracking", async () => {
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Quanto tenho de cartão para pagar?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result?.response).toMatch(/211,67/);
    expect(mock.inserts).toEqual([]);
  });
  it("asks for confirmation without writing", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei a fatura do XP de agosto",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({ intent: "settle_card_invoice", action: "confirmation" });
    expect(mock.inserts).toEqual([]);
  });

  it("blocks the confirmed write while the remote settlement schema is unavailable", async () => {
    vi.stubEnv("PARTIAL_SETTLEMENT_SCHEMA_ENABLED", "false");
    const mock = mockSupabase();
    const conversation: ConversationMessage[] = [
      { role: "user", text: "Paguei a fatura do XP de agosto" },
      {
        role: "assistant",
        text: "Encontrei a fatura projetada do XP com vencimento em 28/08 no valor de R$ 166,67. Quer registrar o pagamento integral?",
      },
    ];
    const result = await routeSettlementIntent({
      text: "sim",
      conversation,
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({ intent: "settle_card_invoice", action: "query" });
    expect(result?.response).toContain("não está disponível");
    expect(mock.inserts).toEqual([]);
    expect(mock.settlements).toEqual([]);
  });

  it("cancels a pending payment without writing", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "não",
      conversation: [
        { role: "user", text: "Paguei a fatura do XP de agosto" },
        { role: "assistant", text: "Quer registrar o pagamento integral?" },
      ],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({ action: "cancelled" });
    expect(mock.inserts).toEqual([]);
  });

  it("does not resurrect a cancelled payment confirmation", async () => {
    const mock = mockSupabase();
    const conversation: ConversationMessage[] = [
      { role: "user", text: "Paguei a fatura do XP de agosto" },
      {
        role: "assistant",
        text: "Encontrei a fatura projetada do XP com vencimento em 28/08 no valor de R$ 166,67. Quer registrar o pagamento integral?",
      },
      { role: "user", text: "não" },
      { role: "assistant", text: "Tudo bem, não registrei o pagamento." },
    ];
    const result = await routeSettlementIntent({
      text: "sim",
      conversation: [...conversation, { role: "user", text: "sim" }],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toBeNull();
    expect(mock.inserts).toEqual([]);
  });

  it("does not resurrect a payment confirmation after a fresh query", async () => {
    const mock = mockSupabase();
    const conversation: ConversationMessage[] = [
      { role: "user", text: "Paguei a fatura do XP de agosto" },
      { role: "assistant", text: "Quer registrar o pagamento integral?" },
      { role: "user", text: "Quanto está minha fatura do Nubank?" },
      { role: "assistant", text: "A fatura do Nubank está sem pagamento registrado." },
    ];
    const result = await routeSettlementIntent({
      text: "sim",
      conversation: [...conversation, { role: "user", text: "sim" }],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toBeNull();
    expect(mock.inserts).toEqual([]);
  });

  it("asks confirmation for a specific amount without writing", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei R$ 100 da fatura do XP de agosto",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({
      action: "confirmation",
      data: { mode: "SPECIFIC_AMOUNT", requestedAmount: 100 },
    });
    expect(mock.inserts).toEqual([]);
  });

  it("keeps payment status queries read-only", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Minha fatura do XP de agosto está paga?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({ intent: "query_card_invoice_status", action: "query" });
    expect(mock.inserts).toEqual([]);
  });

  it("does not classify aggregate payable questions as settlement writes", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Quanto tenho de cartão para pagar este mês?",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({ action: "query" });
    expect(result?.response).toMatch(/211,67/);
    expect(mock.inserts).toEqual([]);
  });

  it("confirms remaining mode and displays the current remaining amount", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei o restante da fatura do XP de agosto",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({
      action: "confirmation",
      data: { mode: "REMAINING", requestedAmount: null },
    });
    expect(result?.response).toMatch(/saldo restante de R\$\s*166,67/i);
    expect(mock.inserts).toEqual([]);
  });

  it("treats explicit partial amount with 'paguei a fatura' as SPECIFIC_AMOUNT", async () => {
    vi.stubEnv("PARTIAL_SETTLEMENT_SCHEMA_ENABLED", "true");
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei a fatura do XP de agosto de 50 reais",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({
      action: "confirmation",
      data: { mode: "SPECIFIC_AMOUNT", requestedAmount: 50 },
    });
    expect(result?.response).toMatch(/R\$\s*50,00/i);
    expect(mock.inserts).toEqual([]);
  });

  it("blocks partial confirmation writes while the schema flag is off", async () => {
    vi.stubEnv("PARTIAL_SETTLEMENT_SCHEMA_ENABLED", "false");
    const mock = mockSupabase();
    const first = await routeSettlementIntent({
      text: "Paguei 100 da fatura do XP de agosto",
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(first?.response).toMatch(/não está disponível/i);
    expect(first?.action).toBe("query");
    expect(mock.inserts).toEqual([]);
  });

  it("uses the same idempotency key on a confirmed partial operation", async () => {
    const previous = process.env["PARTIAL_SETTLEMENT_SCHEMA_ENABLED"];
    process.env["PARTIAL_SETTLEMENT_SCHEMA_ENABLED"] = "true";
    try {
      const mock = mockSupabase();
      const first = await routeSettlementIntent({
        text: "Paguei 100 da fatura do XP de agosto",
        supabase: mock.supabase,
        userId: "user-1",
      });
      const conversation: ConversationMessage[] = [
        { role: "user", text: "Paguei 100 da fatura do XP de agosto" },
        {
          role: "assistant",
          text: first!.response,
          metadata: settlementMetadata(first!),
        },
      ];
      const result = await routeSettlementIntent({
        text: "sim",
        conversation,
        supabase: mock.supabase,
        userId: "user-1",
      });
      expect(result?.action).toBe("write");
      expect(mock.inserts).toEqual(["rpc"]);
      expect(first?.data.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/i);
    } finally {
      if (previous === undefined) delete process.env["PARTIAL_SETTLEMENT_SCHEMA_ENABLED"];
      else process.env["PARTIAL_SETTLEMENT_SCHEMA_ENABLED"] = previous;
    }
  });

  it("uses an unambiguous recent invoice for short follow-up queries", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Quanto ainda falta?",
      conversation: [
        { role: "user", text: "Paguei 100 da fatura do XP de agosto" },
        { role: "assistant", text: "Pagamento registrado. Ainda faltam R$66,67." },
      ],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({ intent: "query_card_invoice_remaining", action: "query" });
    expect(result?.response).toMatch(/faltam/i);
    expect(mock.inserts).toEqual([]);
  });

  it("allows a short second payment only with recent invoice context", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei mais 30",
      conversation: [{ role: "user", text: "Paguei 100 da fatura do XP de agosto" }],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({
      action: "confirmation",
      data: { mode: "SPECIFIC_AMOUNT", requestedAmount: 30 },
    });
    expect(mock.inserts).toEqual([]);
  });

  it("preserves recent invoice context through an unqualified remaining query", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei mais 30",
      conversation: [
        { role: "user", text: "Paguei 100 da fatura do XP de agosto" },
        {
          role: "assistant",
          text: "Pagamento de R$100,00 registrado. Ainda faltam R$66,67 nessa fatura.",
        },
        { role: "user", text: "Quanto ainda falta pagar?" },
        { role: "assistant", text: "Faltam R$66,67 na fatura do XP." },
      ],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({
      action: "confirmation",
      data: { mode: "SPECIFIC_AMOUNT", requestedAmount: 30 },
    });
    expect(mock.inserts).toEqual([]);
  });

  it("handles the current short follow-up when the caller includes it in context", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei mais 30",
      conversation: [
        { role: "user", text: "Paguei 100 da fatura do XP de agosto" },
        {
          role: "assistant",
          text: "Pagamento de R$100,00 registrado. Ainda faltam R$66,67 nessa fatura.",
          metadata: {
            settlementCardId: card.id,
            settlementBillingDueDate: "2026-08-28",
          },
        },
        { role: "user", text: "Quanto ainda falta pagar?" },
        { role: "assistant", text: "Faltam R$66,67 na fatura do XP." },
        { role: "user", text: "Paguei mais 30" },
      ],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toMatchObject({
      action: "confirmation",
      data: { mode: "SPECIFIC_AMOUNT", requestedAmount: 30 },
    });
    expect(mock.inserts).toEqual([]);
  });

  it("does not resurrect recent settlement context after a different query", async () => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text: "Paguei mais 30",
      conversation: [
        { role: "user", text: "Paguei 100 da fatura do XP de agosto" },
        { role: "assistant", text: "Pagamento registrado." },
        { role: "user", text: "Quanto está minha fatura do Nubank?" },
      ],
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toBeNull();
    expect(mock.inserts).toEqual([]);
  });

  it.each([
    "Paguei a Netflix com o cartão Nubank, 65 reais",
    "Paguei 80 reais no mercado com o cartão XP",
    "Paguei 100 da conta de luz no Nubank",
    "Paguei parte da compra no Nubank",
    "Paguei 200 no Nubank",
  ])("keeps false or ambiguous settlement wording safe: %s", async (text) => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({ text, supabase: mock.supabase, userId: "user-1" });
    expect(result).toBeNull();
    expect(mock.inserts).toEqual([]);
  });

  it.each([
    "Paguei a Netflix com o cartão Nubank, 65 reais",
    "Paguei 80 reais de internet no XP",
    "Paguei o estacionamento com o Nubank, 30 reais",
    "Paguei o seguro da moto no Pix, 165 reais",
  ])("does not classify merchant payments as invoice settlement: %s", async (text) => {
    const mock = mockSupabase();
    const result = await routeSettlementIntent({
      text,
      supabase: mock.supabase,
      userId: "user-1",
    });
    expect(result).toBeNull();
    expect(mock.inserts).toEqual([]);
  });
});
