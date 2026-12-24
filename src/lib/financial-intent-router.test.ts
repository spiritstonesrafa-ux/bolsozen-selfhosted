import { describe, expect, it, vi } from "vitest";
import {
  categoryFor,
  cleanInstallmentDescription,
  isDeterministicExpenseText,
  parseInstallment,
  routeFinancialIntent,
} from "@/lib/financial-intent-router.server";
import { normalizeFinancialCategory } from "@/lib/financial-validation";

const cards = [
  {
    id: "00000000-0000-0000-0000-000000000001",
    name: "CARD_A",
    active: true,
    closingDay: 20,
    dueDay: 28,
    createdAt: "",
    updatedAt: "",
  },
];

function editableLatestTransaction(): Record<string, unknown> {
  return {
    id: "transaction-r06",
    user_id: "user-1",
    kind: "expense",
    amount: 75,
    category: "Outros",
    description: "Gasto no cartão",
    occurred_at: "2026-08-20",
    payment_method: "credit_card",
    card_id: cards[0]!.id,
    commitment_id: null,
    billing_closing_date: "2026-08-20",
    billing_due_date: "2026-09-28",
    installment_number: null,
    installment_total: null,
    installment_total_amount: null,
    parceled: false,
  };
}

function mockSupabase(options: { latestTransaction?: Record<string, unknown> } = {}) {
  const inserts: Array<Record<string, unknown>> = [];
  let updates = 0;
  const updateTables: string[] = [];
  const builder = (table: string) => {
    let operation = "select";
    let operationId: string | undefined;
    const chain: Record<string, (...args: never[]) => unknown> = {
      select: () => chain,
      eq: (key: string, value: string) => {
        if (key === "operation_id") operationId = value;
        return chain;
      },
      neq: () => chain,
      gte: () => chain,
      lte: () => chain,
      ilike: () => chain,
      or: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: () =>
        Promise.resolve({
          data:
            table === "transactions" && options.latestTransaction
              ? options.latestTransaction
              : table === "credit_cards"
                ? {
                    id: cards[0]!.id,
                    user_id: "user-1",
                    name: cards[0]!.name,
                    active: true,
                    closing_day: cards[0]!.closingDay,
                    due_day: cards[0]!.dueDay,
                    created_at: "",
                    updated_at: "",
                  }
                : table === "commitments" && operationId
                  ? (inserts.find((r) => r["operation_id"] === operationId) ?? null)
                  : table === "commitments"
                    ? {
                        id: "commitment-1",
                        user_id: "user-1",
                        commitment_type: "installment",
                        transaction_kind: "expense",
                        description: "ps5",
                        category: "Outros",
                        amount: 360,
                        frequency: "monthly",
                        due_day: null,
                        installment_total: 8,
                        installment_current: 1,
                        installment_total_amount: 2880,
                        first_charge_at: "2026-08-18",
                        next_charge_at: "2026-08-18",
                        auto_generate: true,
                        active: true,
                        payment_method: "credit_card",
                        card_id: cards[0]!.id,
                      }
                    : null,
          error: null,
        }),
      single: () => Promise.resolve({ data: null, error: null }),
      insert: (value: Record<string, unknown>) => {
        operation = "insert";
        inserts.push(value);
        return chain;
      },
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve(
          operation === "insert"
            ? { data: { id: "transaction-1" }, error: null }
            : table === "transactions" && options.latestTransaction
              ? { data: [options.latestTransaction], error: null }
              : { data: [], error: null },
        ).then(resolve),
      update: () => {
        operation = "update";
        updates += 1;
        updateTables.push(table);
        return chain;
      },
    };
    return chain;
  };
  return {
    inserts,
    updates: () => updates,
    updatesFor: (table: string) => updateTables.filter((value) => value === table).length,
    supabase: {
      from: (table: string) => builder(table),
      async rpc(
        _name: string,
        {
          p_request: r,
          p_transaction,
          p_operation,
        }: {
          p_transaction?: Record<string, unknown>;
          p_operation?: string;
          p_request: { purchase: Record<string, unknown>; transaction?: Record<string, unknown> };
        },
      ) {
        if (_name === "create_chat_transaction" && p_transaction) {
          inserts.push({ ...p_transaction, operation_id: p_operation });
          return { data: "transaction-1", error: null };
        }
        const replayed = inserts.some((x) => x["operation_id"] === r.purchase["operation_id"]);
        if (!replayed) {
          inserts.push(r.purchase);
          if (r.transaction) inserts.push(r.transaction);
        }
        return { data: { id: "commitment-1", tx: "transaction-1", replayed }, error: null };
      },
    } as never,
  };
}

describe("deterministic expense routing signals", () => {
  it.each([
    ["Comprei uma impressora 3D em 15x de 263,83 no MP", "Impressora 3D"],
    ["Comprei o DIO GLOBAL em 7x de 53,88", "DIO Global"],
    ["Comprei uma TV TCL 75 polegadas em 10x de 445 no cartão XP", "TV TCL 75 polegadas"],
    ["Comprei um PS5 em 8x de 360 no Nubank", "PS5"],
    ["Comprei um iPhone 15 em 12x de 400 no XP", "iPhone 15"],
    ["Comprei um Galaxy S24 em 10x de 350 no MP", "Galaxy S24"],
    ["Comprei uma licença Windows 11 em 5x de 60 no Nubank", "Licença Windows 11"],
  ])("normalizes installment label: %s", (input, expected) => {
    expect(cleanInstallmentDescription(input)).toBe(expected);
  });

  it.each([
    ["Comprei um PS5 em 8x de 360 no Nubank", "PS5", 8, 360, 2880],
    ["Comprei um Galaxy S24 em 10x de 350 no MP", "Galaxy S24", 10, 350, 3500],
    ["Comprei um iPhone 15 em 12x de 400 no XP", "iPhone 15", 12, 400, 4800],
    [
      "Comprei uma licença do Windows 11 em 5x de 60 no Nubank",
      "Licença do Windows 11",
      5,
      60,
      300,
    ],
    ["Comprei uma impressora 3D em 15x de 263,83 no MP", "Impressora 3D", 15, 263.83, 3957.45],
    ["Comprei uma TV TCL 75 polegadas em 10x de 445 no XP", "TV TCL 75 polegadas", 10, 445, 4450],
  ])("prioritizes semantic product numbers: %s", (text, _label, total, amount, totalAmount) => {
    expect(parseInstallment(text)).toMatchObject({ total, amount, totalAmount });
  });

  it.each([
    ["Comprei um celular de 2400 em 12x no Nubank", 12, 200, 2400],
    ["Comprei um carro por 10000 parcelado em 6x no MP", 6, 10000 / 6, 10000],
    ["3600 em 10x", 10, 360, 3600],
    ["10000 parcelado em 6 vezes", 6, 10000 / 6, 10000],
    ["Comprei em 3x de 50.50", 3, 50.5, 151.5],
    ["Comprei em 3x de 1.250,50", 3, 1250.5, 3751.5],
    ["150.50 em 2x", 2, 75.25, 150.5],
  ])("preserves total-first installment grammar: %s", (text, total, amount, totalAmount) => {
    expect(parseInstallment(text)).toMatchObject({ total, amount, totalAmount });
  });
  it.each([
    "Todo mês dia 4 eu pago 99 reais da assinatura do ChatGPT",
    "Crie uma recorrência mensal de 99 reais para o ChatGPT no dia 4",
  ])("routes natural recurring creation: %s", async (text) => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text,
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });
    expect(result).toMatchObject({ handled: true, intent: "create_recurring", action: "create" });
  });

  it("asks for missing recurring fields instead of routing to query or budget", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Crie uma recorrência para a assinatura ChatGPT",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });
    expect(result).toMatchObject({
      handled: true,
      intent: "create_recurring",
      action: "clarification",
    });
    expect(mock.inserts).toHaveLength(0);
  });

  it("keeps a completed recurring follow-up out of the budget router", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Crie uma recorrência para a assinatura da Netflix 55 reais todo dia 10",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });
    expect(result).toMatchObject({ handled: true, intent: "create_recurring", action: "create" });
  });

  it.each([
    ["Gastei 14 reais em lazer", "Lazer"],
    ["Gastei 28 reais com alimentação", "Alimentação"],
    ["Abasteci 30 reais", "Combustível"],
    ["Vou abastecer 31 reais", "Combustível"],
    ["Registrei um abastecimento de 32 reais", "Combustível"],
    ["Coloquei 80 reais de gasolina", "Combustível"],
    ["Coloquei 70 reais de etanol", "Combustível"],
    ["Coloquei 60 reais de álcool", "Combustível"],
    ["Coloquei 50 reais de diesel", "Combustível"],
    ["Coloquei 40 reais de GNV", "Combustível"],
  ])("infers the canonical category for %s", (text, expected) => {
    expect(categoryFor(text, false)).toBe(expected);
  });

  it.each([
    ["lazer", "Lazer"],
    ["ALIMENTACAO", "Alimentação"],
    ["alimentação", "Alimentação"],
    ["combustivel", "Combustível"],
    ["SAUDE", "Saúde"],
  ])("normalizes %s to %s", (text, expected) => {
    expect(normalizeFinancialCategory(text)).toBe(expected);
  });

  it.each([
    "Abasteci 30 reais",
    "Abasteci 31 reais no Pix",
    "Vou abastecer 31 reais",
    "Registrei um abastecimento de 32 reais",
    "Coloquei 80 reais de gasolina",
    "Coloquei 70 reais de etanol no cartão",
    "Coloquei 60 reais de álcool",
    "Coloquei 50 reais de diesel",
    "Coloquei 40 reais de GNV",
    "Passei 180 reais de gasolina no cartão CARD_A",
    "Passei 50 reais no cartão CARD_A",
  ])("recognizes an unambiguous expense action: %s", (text) => {
    expect(isDeterministicExpenseText(text)).toBe(true);
  });

  it.each([
    "Passei no mercado",
    "Passei no Nubank",
    "Passei 50",
    "Passei meu cartão para outra pessoa",
  ])("does not write an underspecified 'passei' phrase: %s", async (text) => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text,
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });
    expect(result).not.toMatchObject({ action: "create" });
    expect(mock.inserts).toHaveLength(0);
  });

  it.each([
    ["Comprei por 600 em 6 vezes", 100, 6, 600],
    ["Gastei 1200 em 12x", 100, 12, 1200],
    ["Foi 300 parcelado em 3", 100, 3, 300],
    ["Comprei 6x de 100", 100, 6, 600],
    ["Comprei 90 em 3 vezes no Nubank", 30, 3, 90],
    ["Comprei 90 reais em 3 vezes no Nubank", 30, 3, 90],
    ["Comprei um teste de 90 em 3 vezes no Nubank", 30, 3, 90],
    ["Comprei um teste de 90 reais em 3 vezes no Nubank", 30, 3, 90],
    ["Comprei AUTO25F teste de 90 em 3 vezes no Nubank", 30, 3, 90],
    ["Comprei AUTO25F teste de 90 reais em 3 vezes no Nubank", 30, 3, 90],
    ["Comprei um ventilador de 500 em 3 vezes no XP", 166.67, 3, 500],
    ["Comprei um ventilador de 500 reais em 3 vezes no XP", 166.67, 3, 500],
    ["Comprei uma TV de 450 reais em 10 vezes no Nubank", 45, 10, 450],
    ["Passei 300 reais em 3 vezes no Nubank", 100, 3, 300],
    ["Gastei 400 reais em 4x no XP", 100, 4, 400],
    ["Passei uma TV de 1200 reais em 6 vezes no Nubank", 200, 6, 1200],
    ["Comprei algo de 90 reais no Nubank", null, null, null],
    ["Comprei algo parcelado em 3 vezes por 90 reais no Nubank", 30, 3, 90],
    ["10000 parcelado em 6x", 1666.6666666666667, 6, 10000],
    ["5000 em 10x", 500, 10, 5000],
    ["10000 parcelado em 6 vezes", 1666.6666666666667, 6, 10000],
    ["vou pagar em 10 de 520", 520, 10, 5200],
    ["10 parcelas de 520", 520, 10, 5200],
    ["10x de 520", 520, 10, 5200],
  ])("normalizes installment wording %s", (text, amount, total, totalAmount) => {
    if (amount === null) {
      expect(parseInstallment(text)).toBeNull();
      return;
    }
    const parsed = parseInstallment(text);
    expect(parsed?.total).toBe(total);
    expect(parsed?.totalAmount).toBe(totalAmount);
    expect(parsed?.amount).toBeCloseTo(amount, 2);
  });

  it.each([
    "Coloquei dinheiro na conta",
    "Comprei um lanche no posto",
    "Paguei estacionamento no posto",
  ])("does not over-classify a non-fuel phrase: %s", (text) => {
    expect(isDeterministicExpenseText(text)).toBe(!text.startsWith("Coloquei"));
    if (text.includes("lanche")) expect(categoryFor(text, false)).toBe("Alimentação");
    if (text.includes("estacionamento")) expect(categoryFor(text, false)).toBe("Outros");
    if (text.includes("conta")) expect(categoryFor(text, false)).toBe("Moradia");
  });

  it("routes a leisure expense through the real write path exactly once", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Gastei 14 reais em lazer no meu cartão CARD_A",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: true, intent: "create_expense", action: "create" });
    expect(mock.inserts).toHaveLength(1);
    expect(mock.inserts[0]).toMatchObject({
      kind: "expense",
      amount: 14,
      category: "Lazer",
      payment_method: "credit_card",
      card_id: cards[0]!.id,
    });
    expect(mock.inserts[0]!["billing_closing_date"]).toEqual(expect.any(String));
    expect(mock.inserts[0]!["billing_due_date"]).toEqual(expect.any(String));
  });

  it.each([
    ["Abasteci 31 reais no CARD_A", "credit_card", cards[0]!.id],
    ["Abasteci 34 reais no Pix", "pix", null],
    ["Abasteci 35 reais no débito", "debit_card", null],
    ["Abasteci 36 reais em dinheiro", "cash", null],
    ["Abasteci 30 reais", null, null],
    ["Coloquei 80 reais de gasolina", null, null],
    ["Coloquei 70 reais de etanol no cartão CARD_A", "credit_card", cards[0]!.id],
  ])("routes fuel exactly once with payment %s", async (text, paymentMethod, cardId) => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text,
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    if (paymentMethod === null) {
      expect(result).toMatchObject({ handled: true, intent: "create_expense", action: "payment" });
      expect(mock.inserts).toHaveLength(0);
    } else {
      expect(result).toMatchObject({ handled: true, intent: "create_expense", action: "create" });
      expect(mock.inserts).toHaveLength(1);
      expect(mock.inserts[0]).toMatchObject({
        kind: "expense",
        category: "Combustível",
        payment_method: paymentMethod,
        card_id: cardId,
      });
    }
  });

  it("asks for payment before recording food wording without a method", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Gastei 28 reais com alimentação",
      supabase: mock.supabase,
      userId: "user-1",
    });

    expect(result).toMatchObject({ handled: true, intent: "create_expense", action: "payment" });
    expect(mock.inserts).toHaveLength(0);
  });

  it("routes natural 'passei' fuel wording as a credit expense", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Passei 180 reais de gasolina no cartão CARD_A",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ intent: "create_expense", action: "create" });
    expect(mock.inserts).toHaveLength(1);
    expect(mock.inserts[0]).toMatchObject({
      kind: "expense",
      amount: 180,
      category: "Combustível",
      payment_method: "credit_card",
      card_id: cards[0]!.id,
    });
  });

  it("asks for payment method instead of treating a location as a card", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Gastei 130 reais ontem no cinema",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: true, intent: "create_expense", action: "payment" });
    expect("response" in result ? result.response : "").toMatch(/como você pagou/i);
    expect(mock.inserts).toHaveLength(0);
  });

  it.each([
    ["Gastei 90 na padaria Rosa Bela, foi no Pix", "pix"],
    ["Comprei pão por 35 reais, paguei no débito", "debit_card"],
    ["Ontem gastei 80 no cinema, foi em dinheiro", "cash"],
  ])("prioritizes a complete new expense over payment edit detection: %s", async (text, method) => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text,
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: true, intent: "create_expense", action: "create" });
    expect(mock.inserts).toHaveLength(1);
    expect(mock.inserts[0]).toMatchObject({ kind: "expense", payment_method: method });
  });

  it.each([1600, 2000, 2200, 2300, 2350, 2400, 2500, 3000])(
    "routes salary income independently of amount: %s",
    async (amount) => {
      const mock = mockSupabase();
      const result = await routeFinancialIntent({
        text: `recebi meu salario de ${amount}`,
        supabase: mock.supabase,
        userId: "user-1",
        cards,
      });

      expect(result).toMatchObject({ handled: true, intent: "create_income", action: "create" });
      expect(mock.inserts).toHaveLength(1);
      expect(mock.inserts[0]).toMatchObject({ kind: "income", amount, category: "Salário" });
    },
  );

  it("routes an installment card follow-up as the pending purchase, not an edit", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "comprei um ps5 no cartão em 8 vezes de 360 foi no cartão CARD_A",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: true, intent: "create_installment", action: "create" });
    expect(mock.inserts).toHaveLength(2);
    expect(mock.inserts[0]).toMatchObject({
      commitment_type: "installment",
      amount: 360,
      installment_total: 8,
      installment_total_amount: 2880,
    });
    expect(mock.inserts[1]).toMatchObject({ kind: "expense", amount: 360 });
  });

  it("routes an explicit installment purchase containing 'foi' as a new purchase", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Comprei um celular, foi 1500 em 10x no CARD_A",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: true, intent: "create_installment", action: "create" });
    expect(mock.updatesFor("transactions")).toBe(0);
    expect(mock.inserts).toHaveLength(2);
    expect(mock.inserts[0]).toMatchObject({
      commitment_type: "installment",
      description: "Celular",
      amount: 150,
      installment_total: 10,
      installment_total_amount: 1500,
      card_id: cards[0]!.id,
    });
  });

  it("keeps consecutive installment purchases independent when later phrases contain 'foi'", async () => {
    const mock = mockSupabase();
    for (const text of [
      "Comprei uma TV, 2550 em 10 vezes no CARD_A",
      "Comprei um celular, foi 1500 em 10x no CARD_A",
      "Comprei um fogão DAKO, foi 3100 em 10 vezes no CARD_A",
      "Comprei uma geladeira Brastemp, 6500 em 10x no CARD_A",
    ]) {
      const result = await routeFinancialIntent({
        text,
        supabase: mock.supabase,
        userId: "user-1",
        cards,
      });
      expect(result).toMatchObject({ intent: "create_installment", action: "create" });
    }

    expect(mock.updatesFor("transactions")).toBe(0);
    const commitments = mock.inserts.filter((row) => row["commitment_type"] === "installment");
    expect(commitments).toHaveLength(4);
    expect(commitments.map((row) => row["amount"])).toEqual([255, 150, 310, 650]);
    expect(commitments.map((row) => row["installment_total_amount"])).toEqual([
      2550, 1500, 3100, 6500,
    ]);
  });

  it.each([
    "O gasto de 2550 foi parcelado em 10x",
    "O gasto de 2550 foi parcelado em 10 vezes",
    "O gasto de 2550 foi parcelado em dez vezes",
    "O gasto de 2550 foi parcelado em 3 parcelas",
  ])("does not interpret installment notation as a category query: %s", async (text) => {
    const mock = mockSupabase({ latestTransaction: editableLatestTransaction() });
    const result = await routeFinancialIntent({
      text,
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: true, intent: "query_error", action: "unsupported" });
    expect("response" in result ? result.response : "").toMatch(/não consigo converter/i);
    expect("response" in result ? result.response : "").not.toMatch(/categoria '10x'/i);
    expect(mock.updates()).toBe(0);
    expect(mock.inserts).toHaveLength(0);
  });

  it("blocks isolated amount edits on a materialized installment", async () => {
    const mock = mockSupabase({
      latestTransaction: {
        ...editableLatestTransaction(),
        amount: 255,
        description: "TV",
        parceled: true,
        installment_number: 1,
        installment_total: 10,
        installment_total_amount: 2550,
        commitment_id: "commitment-tv",
      },
    });
    const result = await routeFinancialIntent({
      text: "corrige o último gasto para 1500",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: true, intent: "query_error", action: "unsupported" });
    expect("response" in result ? result.response : "").toMatch(/parcelamento/i);
    expect(mock.updates()).toBe(0);
  });

  it("asks for the essential amount without creating a partial transaction", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Comprei uma coisa no mercado",
      supabase: mock.supabase,
      userId: "user-1",
    });

    expect(result).toMatchObject({
      handled: true,
      intent: "create_expense",
      action: "clarification",
    });
    expect("response" in result ? result.response : "").toMatch(/qual foi o valor/i);
    expect(mock.inserts).toHaveLength(0);
  });

  it("routes a resolved pending expense as a create, not an edit", async () => {
    const mock = mockSupabase();
    const result = await routeFinancialIntent({
      text: "Comprei uma coisa no mercado 80 reais no Pix",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });
    expect(result).toMatchObject({ intent: "create_expense", action: "create" });
    expect(result).not.toMatchObject({ intent: "query_error", action: "not_found" });
    expect(mock.inserts).toHaveLength(1);
    expect(mock.inserts[0]).toMatchObject({ kind: "expense", amount: 80, payment_method: "pix" });
  });

  it("R06 routes a credit-to-Pix correction through the generic editor", async () => {
    const latestTransaction = editableLatestTransaction();
    const mock = mockSupabase({ latestTransaction });
    const result = await routeFinancialIntent({
      text: "foi no Pix, não no cartão",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({
      handled: true,
      intent: "edit_transaction_payment",
      action: "edit",
      data: { id: "transaction-r06" },
    });
    expect(mock.updates()).toBe(1);
    expect(mock.inserts).toHaveLength(0);
  });

  it.each([
    "foi no Pix",
    "era no Pix",
    "na verdade foi no Pix",
    "troca o pagamento para Pix",
    "foi no débito, não no cartão",
    "foi em dinheiro, não no cartão",
    "foi no cartão CARD_A, não no Pix",
  ])(
    "routes payment correction through the editor without a pending installment: %s",
    async (text) => {
      const latestTransaction = editableLatestTransaction();
      if (text.includes("não no Pix"))
        Object.assign(latestTransaction, {
          payment_method: "pix",
          card_id: null,
          billing_closing_date: null,
          billing_due_date: null,
        });
      const mock = mockSupabase({ latestTransaction });
      const result = await routeFinancialIntent({
        text,
        supabase: mock.supabase,
        userId: "user-1",
        cards,
      });

      expect(result).toMatchObject({
        handled: true,
        intent: "edit_transaction_payment",
        action: "edit",
        data: { id: "transaction-r06" },
      });
      expect(mock.updates()).toBe(1);
      expect(mock.inserts).toHaveLength(0);
    },
  );

  it("does not claim a payment edit without an editing context", async () => {
    const mock = mockSupabase({ latestTransaction: editableLatestTransaction() });
    const result = await routeFinancialIntent({
      text: "Pix",
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({ handled: false, skipLLM: false });
    expect(mock.updates()).toBe(0);
  });

  it.each([
    ["na verdade foram 80", "edit_transaction_amount"],
    ["foi 80", "edit_transaction_amount"],
    ["Troca meu último gasto para Alimentação", "edit_transaction_category"],
  ])("preserves existing correction routing: %s", async (text, intent) => {
    const mock = mockSupabase({ latestTransaction: editableLatestTransaction() });
    const result = await routeFinancialIntent({
      text,
      supabase: mock.supabase,
      userId: "user-1",
      cards,
    });

    expect(result).toMatchObject({
      handled: true,
      intent,
      action: "edit",
      data: { id: "transaction-r06" },
    });
    expect(mock.updates()).toBe(1);
  });

  it.each([
    "Comprei um lanche no posto por 20 reais",
    "Comprei água no posto por 5 reais",
    "Paguei estacionamento no posto",
  ])("keeps non-fuel object from becoming fuel: %s", (text) => {
    expect(categoryFor(text, false)).not.toBe("Combustível");
  });
});

it("replays an installment message by operation ID without another write", async () => {
  const mock = mockSupabase();
  const input = {
    text: "Comprei um celular, foi 1500 em 10x no CARD_A",
    supabase: mock.supabase,
    userId: "user-1",
    cards,
    operationId: "chat:test-1",
  };
  await routeFinancialIntent(input);
  const replay = await routeFinancialIntent(input);
  expect(mock.inserts).toHaveLength(2);
  expect(replay).toMatchObject({
    handled: true,
    intent: "create_installment",
    response: expect.stringMatching(/já estava cadastrado/),
  });
});
it("does not rewrite the historical cycle for a payment already selected", async () => {
  const mock = mockSupabase({ latestTransaction: editableLatestTransaction() });
  const result = await routeFinancialIntent({
    text: "foi no cartão CARD_A, não no Pix",
    supabase: mock.supabase,
    userId: "user-1",
    cards,
  });
  expect(result).toMatchObject({ intent: "edit_transaction_payment" });
  expect(mock.updates()).toBe(0);
});

describe("Integridade das escritas pelo chat", () => {
  it.each([
    ["na segunda parcela do curso", "2026-12-24"],
    ["na quarta prestação ontem", "2026-12-23"],
    ["na quinta parcela na sexta-feira", "2026-12-18"],
    ["há um mês", "2026-11-24"],
    ["há 2 meses", "2026-10-24"],
    ["há um ano", "2025-12-24"],
    ["2 anos atrás", "2024-12-24"],
    ["há uma semana", "2026-12-17"],
    ["dia 5 de novembro", "2026-11-05"],
    ["dia 5 do mês passado", "2026-11-05"],
    ["dia 5 do mês que vem", "2027-01-05"],
    ["dia 5 de novembro de 2025", "2025-11-05"],
    ["em 5 de novembro de 2025", "2025-11-05"],
    ["dia 29 de fevereiro de 2024", "2024-02-29"],
    ["em 2026-12-01", "2026-12-01"],
    ["dia 05/11/2025", "2025-11-05"],
    ["anteontem", "2026-12-22"],
    ["há 2 dias", "2026-12-22"],
    ["há três dias", "2026-12-21"],
    ["segunda passada", "2026-12-21"],
  ])("envia a data correta em %s", async (expression, date) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-24T12:00:00Z"));
      const db = mockSupabase();
      await routeFinancialIntent({
        text: "Gastei R$ 40 no Pix " + expression,
        supabase: db.supabase,
        userId: "u",
      });
      expect(db.inserts).toEqual([expect.objectContaining({ amount: 40, occurred_at: date })]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["Gastei 20 reais e cinquenta no Pix", 20.5],
    ["Gastei R$ 20 e cinquenta e três centavos no Pix", 20.53],
    ["Gastei 20 reais e cinco centavos no Pix", 20.05],
    ["Gastei 20 reais e 50 centavos no Pix", 20.5],
    ["Comprei 2 pães por 10 reais no Pix", 10],
    ["Comprei 1 kg de carne por R$ 47,90 no Pix", 47.9],
    ["Paguei por 2 cafés por 12 reais no Pix", 12],
    ["Paguei por 2 cafés no Pix 18,50", 18.5],
    ["Paguei 2 cafés por 12 reais no Pix", 12],
    ["Paguei 30 no Pix", 30],
    ["Comprei 30 no Pix", 30],
    ["Comprei 1 real no Pix", 1],
    ["Comprei 2 livros por 50 reais no Pix", 50],
    ["Comprei 2 cafés no Pix 18,50", 18.5],
    ["Recebi R$ 2k de salário", 2000],
    ["Gastei 2,5k no pix", 2500],
    ["Gastei 2 mil e cinquenta no Pix", 2050],
    ["Gastei 2 mil e cinquenta e três reais no Pix", 2053],
    ["Recebi 2 mil reais de salário", 2000],
    ["Recebi R$ 2 mil de salário", 2000],
    ["Recebi 1,5 mil reais de salário", 1500],
    ["Recebi R$ 1 234,56 de salário", 1234.56],
    ["Gastei 1.234,56 no Pix", 1234.56],
    ["Gastei 1.500 no Pix", 1500],
    ["Recebi 3 milhões", 3000000],
    ["Gastei 150 conto no Pix", 150],
    ["Gastei 50 pila no Pix", 50],
    ["Recebi R$1234,56 de salário", 1234.56],
    ["Recebi R$ 3200", 3200],
    ["Gastei R$ 12.50 no pix", 12.5],
    ["Gastei R$ 1.234,56 no pix", 1234.56],
    ["Recebi 1234,56 reais", 1234.56],
  ] as const)("envia o valor completo ao banco em %s", async (text, amount) => {
    const { supabase, inserts } = mockSupabase();
    const response = await routeFinancialIntent({
      text,
      supabase,
      userId: "user-1",
      operationId: "chat:mensagem",
    });
    expect(response).toMatchObject({
      handled: true,
      action: "create",
      data: { id: "transaction-1" },
    });
    expect(inserts).toEqual([expect.objectContaining({ amount, operation_id: "chat:mensagem" })]);
  });
  it.each([
    "Não gastei 20 reais no Pix",
    "Não recebi 400 reais",
    "Ainda não recebi meu salário de R$ 3.200",
    "não foi 20, foi 30",
    "Recebi R$ 1 23,45 de salário",
    "Recebi 2 mil e 500 reais",
    "Recebi 2 mil ou 3 mil de salário",
    "Gastei 30 no Pix há alguns meses",
    "Gastei 30 no Pix há um mês ou ontem",
    "Gastei 30 no Pix dia 31 de fevereiro",
    "Gastei 30 no Pix dia 5 de nov",
    "Comprei 2 cafés de 5 reais cada no Pix",
    "Gastei 30 no Pix dia 29 de fevereiro de 2025",
    "Gastei 30 no Pix em 2026-02-29",
    "Gastei 30 no Pix em 05/11/25",
    "Gastei 30 no Pix dia 5 de novembro ou 6 de dezembro",
    "Gastei R$ 20 ou trinta no Pix",
    "Gastei trinta ou 20 reais no Pix",
    "Gastei 30 dólares no Pix",
    "Gastei US$ 30 no Pix",
    "Gastei €30 no Pix",
    "Recebi 30 USD de salário",
    "Gastei R$ 30 ou 40 no Pix",
    "Gastei 30 no Pix e 20 reais em dinheiro",
    "Recebi R$ 1.200 de salário e 300 de bônus",
    "Gastei R$ 12.34,56 no Pix",
    "Gastei R$ 30 no Pix há alguns dias",
    "Gastei R$ 30 no Pix anteontem ou ontem",
    "Gastei R$ 30 no Pix há 2 dias ou 3 dias atrás",
    "Gastei R$ -30 no Pix",
    "Gastei R$ 30 no Pix há 2 ou 3 dias",
    "Recebi 2 mil e quinhentos reais",
    "Gastei R$ 1. 234,56 no Pix",
    "Gastei R$ 12,543 no Pix",
    "Recebi R$ 1.23.456",
    "Não confirmo, não apague meu último gasto",
  ])("não escreve nem delega à IA em %s", async (text) => {
    const db = mockSupabase({ latestTransaction: editableLatestTransaction() });
    expect(
      await routeFinancialIntent({ text, supabase: db.supabase, userId: "user-1" }),
    ).toMatchObject({
      handled: true,
      skipLLM: true,
      action: expect.stringMatching(/cancelled|ambiguous/),
    });
    expect(db.inserts).toHaveLength(0);
    expect(db.updates()).toBe(0);
  });
  it.each([
    "Paguei por 2 cafés no Pix",
    "Paguei por 3 livros em dinheiro",
    "Paguei ontem por 2 cafés no Pix",
    "Paguei 2 cafés no Pix",
    "Paguei 3 livros em dinheiro",
    "Comprei 2 cafés no Pix",
    "Comprei 3 livros no Pix",
    "Comprei hoje 2 livros no Pix",
    "Comprei 2 cafés e 3 pães no Pix",
    "Comprei 1 kg de carne no Pix",
    "Comprei 1,5 litros de leite no Pix",
    "Gastei no mercado 3 itens no Pix",
  ])("pede o preço sem gravar uma quantidade em %s", async (text) => {
    const db = mockSupabase();
    const reply = await routeFinancialIntent({ text, supabase: db.supabase, userId: "u" });
    expect(reply).toMatchObject({
      handled: true,
      skipLLM: true,
      action: "clarification",
      response: expect.stringMatching(/valor/),
    });
    expect(db.inserts).toEqual([]);
    expect(db.updates()).toBe(0);
  });
  it.each([
    "Gastei 30 no Pix mês retrasado",
    "Gastei 30 no Pix no ano passado",
    "Gastei 30 no Pix em novembro",
    "Gastei 20 no Pix semana passada",
    "Recebi 100 no mês passado",
    "Paguei por 2 cafés no Pix",
    "Paguei por 3 livros em dinheiro",
    "Paguei ontem por 2 cafés no Pix",
    "Paguei 2 cafés no Pix",
  ])("pede os dados que faltam sem alterar o histórico em %s", async (text) => {
    const db = mockSupabase({ latestTransaction: editableLatestTransaction() });
    expect(await routeFinancialIntent({ text, supabase: db.supabase, userId: "u" })).toMatchObject({
      handled: true,
      skipLLM: true,
      action: "clarification",
      response: expect.stringMatching(text.startsWith("Paguei") ? /valor/ : /dia/),
    });
    expect(db.inserts).toEqual([]);
    expect(db.updates()).toBe(0);
  });
  it("distingue a negação da forma de pagamento", async () => {
    const db = mockSupabase();
    await routeFinancialIntent({
      text: "Gastei 20 no Pix, não no cartão",
      supabase: db.supabase,
      userId: "u",
      cards,
    });
    expect(db.inserts).toEqual([expect.objectContaining({ amount: 20, payment_method: "pix" })]);
  });
  it("preserva a chave da mensagem em cada reenvio", async () => {
    const db = mockSupabase();
    for (const operationId of ["chat:A", "chat:A", "chat:B"]) {
      await routeFinancialIntent({
        text: "Gastei 42 reais no almoço e paguei em dinheiro.",
        operationId,
        supabase: db.supabase,
        userId: "user-1",
      });
    }
    expect(db.inserts.map((item) => item["operation_id"])).toEqual(["chat:A", "chat:A", "chat:B"]);
  });
});
