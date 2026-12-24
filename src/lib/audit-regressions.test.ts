import { parseBackup, restoreFinancialBackup } from "./backup.server";
import { payCommitment } from "./agenda.functions";
import { validateChatBody } from "./chat-hardening.server";
import { listFinancialHistory } from "./finance.functions";
import { getPayableInvoices, payableInvoiceSummary } from "./invoice-read-model.server";
import { getDashboardAnalyticsData } from "./dashboard.functions";
import { expect, it, vi } from "vitest";
import { resolveBillingCycle } from "./billing-cycle";
import {
  createManualTransaction,
  updateManualTransaction,
  exportBackup,
  addToGoal,
} from "./finance.functions";
import {
  listCommitments,
  createInstallmentPurchase,
  serializeCommitment,
  type CommitmentRow,
} from "./commitments.server";
import { buildKnownProjection } from "./financial-projection-engine.server";
import { calculateBudgetSpent } from "./financial-budget-engine.server";
import { getMonthlyFinancialSummary } from "./financial-analytics-engine.server";
import { contributeToGoal } from "./financial-goal-engine.server";
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const chain = { middleware: () => chain, validator: () => chain, handler: (fn: unknown) => fn };
    return chain;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
const uid = "00000000-0000-4000-8000-000000000001";
const card = "00000000-0000-4000-8000-000000000002";
const tx = {
  id: uid,
  amount: 100,
  kind: "expense",
  category: "Outros",
  description: "Teste",
  occurred_at: "2026-12-20",
  payment_method: "credit_card",
  card_id: card,
  billing_due_date: "2026-12-31",
  billing_closing_date: "2026-12-25",
};
type Row = Record<string, unknown>;
function fixture(rows: Record<string, Row[]> = {}, cap = 100, failAt = 0) {
  const writes: Row[] = [];
  const db = {
    from(table: string) {
      let start = 0,
        limit = cap,
        after = "",
        patch: Row | undefined;
      const chain = {
        select: () => chain,
        eq: () => chain,
        or: () => chain,
        order: () => chain,
        not: () => chain,
        lte: () => chain,
        gte: () => chain,
        lt: () => chain,
        gt: (_k: string, id: string) => {
          after = id;
          return chain;
        },
        limit: (n: number) => {
          limit = Math.min(n, cap);
          return chain;
        },
        range: (a: number, b: number) => {
          start = a;
          limit = Math.min(cap, b - a + 1);
          return chain;
        },
        insert: (v: Row) => {
          patch = v;
          writes.push(v);
          return chain;
        },
        update: (v: Row) => {
          patch = v;
          writes.push(v);
          return chain;
        },
        maybeSingle: async () => ({
          data: patch ? { ...rows[table]?.[0], ...patch, id: uid } : (rows[table]?.[0] ?? null),
          error: null,
        }),
        then: (resolve: (v: unknown) => void) => {
          const all = rows[table] ?? [];
          const index = after ? all.findIndex((r) => r["id"] === after) + 1 : start;
          if (failAt && (index >= failAt || failAt < 0))
            return resolve({ data: null, error: { message: "offline" } });
          resolve({
            data: all.slice(index, index + limit),
            count: all.length - (after ? index : 0),
            error: null,
          });
        },
      };
      return chain;
    },
    rpc: vi.fn(async (_name: string, args: Row) => {
      if (_name === "create_chat_transaction") {
        writes.push(args["p_transaction"] as Row);
        return { data: uid, error: null };
      }
      if (_name === "invoice_balances") return { data: [], error: null };
      if (_name === "cash_balance_totals")
        return { data: { status: "NOT_CONFIGURED" }, error: null };
      if (_name === "finance_revision") return { data: "1", error: null };
      if (_name === "apply_commitment_event") {
        if (failAt < 0) throw new Error("offline");
        const r = args["p_request"] as { purchase: Row; confirmed: boolean; transaction?: Row };
        const p = r.purchase;
        if (
          !r.confirmed &&
          rows["commitments"]?.some((c) =>
            [
              "card_id",
              "description",
              "first_charge_at",
              "installment_total",
              "payment_method",
              "installment_total_amount",
            ].every((k) => c[k] === p[k]),
          )
        )
          return { data: null, error: new Error("confirmo nova compra") };
        writes.push(p);
        if (r.transaction) writes.push(r.transaction);
        return { data: { id: uid, replayed: false, tx: r.transaction ? uid : null }, error: null };
      }
      return {
        data: {
          status: "ok",
          goal: {
            id: uid,
            user_id: uid,
            saved_amount: 90 + Number(args["p_delta"]),
            target_amount: 100,
            completed: true,
          },
        },
        error: null,
      };
    }),
  };
  return { context: { supabase: db as never, userId: uid }, db, writes };
}
function call(fn: unknown, context: unknown, data: Row = {}) {
  return (fn as (v: unknown) => Promise<unknown>)({ context, data });
}
const settings = [{ activated_at: "2026-12-15T03:00:00Z", opening_balance: 1000 }];
const cards = [{ id: card, active: true, closing_day: 25, due_day: 31, name: "A", user_id: uid }];
it("01 rejects backdated cash through both form actions", async () => {
  const cash = { ...tx, card_id: null, payment_method: "pix" };
  for (const fn of [createManualTransaction, updateManualTransaction]) {
    const { context, writes } = fixture({ cash_balance_settings: settings, transactions: [cash] });
    await expect(call(fn, context, { ...cash, occurred_at: "2026-12-01" })).rejects.toThrow(
      /anterior/,
    );
    expect(writes).toHaveLength(0);
  }
});
it("01 accepts the activation day in São Paulo", async () => {
  const { context, writes } = fixture({
    cash_balance_settings: [{ activated_at: "2026-12-16T02:59:59Z" }],
  });
  await call(createManualTransaction, context, {
    operationId: uid,
    ...tx,
    occurred_at: "2026-12-15",
    payment_method: "pix",
    card_id: null,
  });
  expect(writes).toHaveLength(1);
});
it("02 updates billing only on a real date change", async () => {
  const { context, writes } = fixture({
    transactions: [tx],
    credit_cards: cards,
    cash_balance_settings: settings,
  });
  const form = {
    id: uid,
    description: "TV",
    amount: 100,
    category: "Outros",
    kind: "expense",
    occurred_at: tx.occurred_at,
  };
  await call(updateManualTransaction, context, form);
  expect(writes[0]).not.toHaveProperty("billing_due_date");
  await call(updateManualTransaction, context, { ...form, occurred_at: "2027-01-02" });
  expect(writes[1]).toMatchObject({
    billing_due_date: "2027-01-31",
    billing_closing_date: "2027-01-25",
  });
});
it("03 always resolves a strictly later due date", () => {
  for (const year of [2026, 2028])
    for (let month = 1; month <= 12; month++)
      for (let closingDay = 1; closingDay <= 31; closingDay++)
        for (let dueDay = 1; dueDay <= 31; dueDay++) {
          const cycle = resolveBillingCycle({
            purchaseDate: year + "-" + String(month).padStart(2, "0") + "-01",
            closingDay,
            dueDay,
          })!;
          if (cycle.dueDate <= cycle.closingDate) throw Error(JSON.stringify(cycle));
        }
});
const many = Array.from({ length: 1201 }, (_, i) => ({
  ...tx,
  id: String(i).padStart(5, "0"),
  amount: 1,
}));
it.each([100, 1000])("05 reads all backup IDs under cap %i", async (cap) => {
  const names = [
    "transactions",
    "commitments",
    "goals",
    "credit_cards",
    "card_budgets",
    "category_budgets",
    "card_settlements",
  ];
  const { context } = fixture(Object.fromEntries(names.map((name) => [name, many])), cap);
  const backup = (await call(exportBackup, context)) as Record<string, typeof many> & {
    counts: Record<string, number>;
  };
  for (const name of names) {
    expect(new Set(backup[name]!.map((t) => t.id)).size).toBe(1201);
    expect(backup.counts[name]).toBe(1201);
  }
});
it("05 fails a partial backup", async () => {
  await expect(
    call(exportBackup, fixture({ transactions: many }, 100, 100).context),
  ).rejects.toThrow(/offline/);
});
it("05 counts every expense for analytics and budgets", async () => {
  const {
    context: { supabase },
  } = fixture({ transactions: many });
  expect(
    (
      await getMonthlyFinancialSummary(
        supabase,
        { start: "2026-12-01", end: "2026-12-31" },
        new Date("2026-12-31T12:00Z"),
      )
    ).expenseTotal,
  ).toBe(1201);
  expect(
    await calculateBudgetSpent(
      supabase,
      uid,
      {
        periodStart: "2026-12-01",
        category: "Outros",
        id: "budget-1",
        limitAmount: 2000,
        createdAt: "2026-12-01",
        updatedAt: "2026-12-01",
      },
      "2026-12-31",
    ),
  ).toBe(1201);
});
it("06/08 chat and form use the same atomic operation with an idempotency key", async () => {
  const { context, db } = fixture({
    goals: [{ id: uid, saved_amount: 90, target_amount: 100, completed: false }],
  });
  await call(addToGoal, context, { id: uid, amount: 10, operationId: "form-1" });
  const result = await contributeToGoal(context.supabase, uid, uid, 10);
  expect(result).toMatchObject({ status: "ok", goal: { completed: true, saved_amount: 100 } });
  expect(db.rpc).toHaveBeenCalledTimes(2);
});
const installment = {
  commitment_type: "installment",
  id: uid,
  description: "TV",
  amount: 33.33,
  installment_total: 3,
  installment_current: 3,
  installment_total_amount: 100,
  transaction_kind: "expense",
  next_charge_at: "2026-12-23",
  first_charge_at: "2026-10-23",
  active: true,
  card_id: card,
  payment_method: "credit_card",
} as CommitmentRow;
it("11 reconciles the last installment on projection and agenda", () => {
  expect(
    buildKnownProjection([installment], 100, { now: new Date("2026-12-22T12:00:00Z") }).next7Days
      .total,
  ).toBe(33.34);
  expect(serializeCommitment(installment).valor_restante).toBe(33.34);
});
it("12 propagates a commitments read failure", async () => {
  await expect(listCommitments(fixture({}, 100, -1).context.supabase)).rejects.toThrow(/offline/);
});
it("12 fetches item 201", async () => {
  expect(
    await listCommitments(fixture({ commitments: many.slice(0, 201) }).context.supabase),
  ).toHaveLength(201);
});
it("13 permits another card for the same purchase", async () => {
  const { context, writes } = fixture({
    commitments: [{ ...installment, next_charge_at: "2099-10-23", first_charge_at: "2099-10-23" }],
    credit_cards: cards,
  });
  await createInstallmentPurchase(context.supabase, uid, {
    tipo: "installment",
    descricao: "TV",
    valor: 33.33,
    categoria: "Outros",
    natureza: "expense",
    total_parcelas: 3,
    valor_total: 100,
    primeira_cobranca: "2099-10-23",
    payment_method: "credit_card",
    card_id: uid,
  });
  expect(writes[0]).toMatchObject({ card_id: uid });
});

it("04/09 requests date bounds for full filtered history", async () => {
  const { context, db } = fixture({ transactions: many, credit_cards: cards }, 200);
  await call(listFinancialHistory, context, {
    range: "month",
    month: "2026-12",
    search: "TV",
    category: "Outros",
    kind: "all",
  });
  expect(db.rpc).toHaveBeenCalledWith(
    "financial_history_page",
    expect.objectContaining({ p_start: "2026-12-01", p_end: "2027-01-01", p_search: "TV" }),
  );
});
it("07 combines past and future balances and identifies paid invoices", async () => {
  const rows = [
    ["2026-11-30", 80, 0],
    ["2026-12-31", 40, 40],
    ["2027-01-31", 90, 0],
  ] as const;
  const { context, db } = fixture({
    credit_cards: cards,
    transactions: rows.map(([billing_due_date, amount]) => ({ ...tx, amount, billing_due_date })),
    card_settlements: [{ amount: 40 }],
  });
  db.rpc.mockResolvedValueOnce({
    data: rows.map(([due, gross, paid]) => ({
      card_id: card,
      name: "A",
      active: true,
      due,
      gross,
      paid,
      quantity: 1,
    })),
    error: null,
  } as never);
  const invoices = await getPayableInvoices(context.supabase, uid, "2026-12-22");
  expect(payableInvoiceSummary(invoices).payableTotal).toBe(170);
  expect(invoices.map((i) => i.status)).toEqual(["UNPAID", "PAID", "UNPAID"]);
});
it("10 keeps December commitments out of November", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-22T15:00:00Z"));
    const { context } = fixture({ commitments: [installment] });
    expect(await call(getDashboardAnalyticsData, context, { month: "2026-11" })).toMatchObject({
      projection: null,
    });
    expect(await call(getDashboardAnalyticsData, context, { month: "2026-12" })).toMatchObject({
      projection: { next7Days: { total: 33.34 } },
    });
  } finally {
    vi.useRealTimers();
  }
});

it("13 asks for confirmation on another identical purchase and accepts another date", async () => {
  const first = "2099-01-23";
  const { context, writes } = fixture({
    commitments: [{ ...installment, first_charge_at: first, next_charge_at: first }],
    credit_cards: cards,
  });
  const input = {
    tipo: "installment",
    descricao: "TV",
    valor: 33.33,
    categoria: "Outros",
    natureza: "expense",
    total_parcelas: 3,
    valor_total: 100,
    primeira_cobranca: first,
    payment_method: "credit_card",
    card_id: card,
  } as const;
  expect(await createInstallmentPurchase(context.supabase, uid, input)).toMatchObject({
    ok: false,
    erro: expect.stringMatching(/confirmo nova compra/),
  });
  expect(writes).toHaveLength(0);
  await createInstallmentPurchase(context.supabase, uid, input, { confirmed: true });
  await createInstallmentPurchase(context.supabase, uid, {
    ...input,
    primeira_cobranca: "2099-01-24",
  });
  expect(writes).toHaveLength(2);
});
it("12 fails closed when duplicate lookup fails", async () => {
  const { context, writes } = fixture({}, 100, -1);
  await expect(
    createInstallmentPurchase(context.supabase, uid, {
      tipo: "installment",
      descricao: "TV",
      valor: 35,
      categoria: "Outros",
      natureza: "expense",
      total_parcelas: 3,
      valor_total: 105,
    }),
  ).rejects.toThrow(/offline/);
  expect(writes).toHaveLength(0);
});

it("06/13 preserves the user message identifier through request validation", () => {
  const message = {
    id: "u-42",
    role: "user",
    parts: [{ type: "text", text: "Adicione 20 na meta viagem" }],
  };
  expect(validateChatBody({ messages: [message] })).toMatchObject({
    ok: true,
    messages: [{ id: "u-42" }],
  });
  expect(validateChatBody({ messages: [{ ...message, id: " " }] })).toMatchObject({
    ok: false,
    status: 400,
  });
});
it("01/02 permits a credit purchase dated before cash activation", async () => {
  const { context, writes } = fixture({
    transactions: [tx],
    credit_cards: cards,
    cash_balance_settings: settings,
  });
  await call(updateManualTransaction, context, {
    id: uid,
    description: "TV",
    amount: 100,
    kind: "expense",
    category: "Outros",
    occurred_at: "2026-12-01",
  });
  expect(writes[0]).toMatchObject({ occurred_at: "2026-12-01", billing_due_date: "2026-12-31" });
});
it("05 never exports a response with repeated IDs", async () => {
  const { context } = fixture({ transactions: [many[0]!, many[0]!] });
  await expect(call(exportBackup, context)).rejects.toThrow(/repetida/);
});
it("07 marks overdue charges, without marking paid or future bills as overdue", async () => {
  const { context, db } = fixture();
  db.rpc.mockResolvedValueOnce({
    data: [
      ["2026-11-30", 80, 0],
      ["2026-12-10", 40, 40],
      ["2027-01-31", 90, 0],
    ].map(([due, gross, paid]) => ({
      card_id: card,
      name: "A",
      active: true,
      due,
      gross,
      paid,
      quantity: 1,
    })),
    error: null,
  } as never);
  expect(
    (await getPayableInvoices(context.supabase, uid, "2026-12-22")).map((row) => row.overdue),
  ).toEqual([true, false, false]);
});

import { routeFinancialIntent } from "./financial-intent-router.server";
import { findGoalCandidates } from "./financial-goal-engine.server";
import { commitmentInputSchema, installmentAmountFor } from "./commitments.server";
it.each([7, 15, 30])("A1 perguntas sobre %i dias nunca viram despesa", async (n) => {
  const { context, writes } = fixture({
    transactions: [{ ...tx, payment_method: "pix", amount: 75 }],
  });
  for (const suffix of ["?", ""]) {
    const reply = await routeFinancialIntent({
      ...context,
      text: "Quanto gastei no Pix nos últimos " + n + " dias" + suffix,
    });
    expect(writes).toHaveLength(0);
    expect(reply).toMatchObject({
      intent: "query_expense",
      response: expect.stringContaining("75,00"),
    });
  }
});
it("A2 procura exata após a primeira página e títulos duplicados", async () => {
  const goals = Array.from({ length: 101 }, (_, i) => ({
    id: String(i).padStart(4, "0"),
    title: i === 0 ? "Viagem Europa" : i === 100 ? "Viagem" : "Outro",
    created_at: "2026-01-01",
    saved_amount: 0,
    target_amount: 20,
  }));
  const { context } = fixture({ goals });
  expect(await findGoalCandidates(context.supabase, uid, "Viagem")).toMatchObject({
    status: "resolved",
    goal: { id: "0100" },
  });
  goals[2]!.title = "Viagem";
  expect(await findGoalCandidates(context.supabase, uid, "Viagem")).toMatchObject({
    status: "ambiguous",
  });
});
it("A7 total semanal inclui a última página e não esconde erros", async () => {
  const rows = many.map((r) => ({ ...r, kind: "income", amount: 1 }));
  for (const limit of [100, 1000]) {
    const { context } = fixture({ transactions: rows }, limit);
    expect(
      await routeFinancialIntent({ ...context, text: "Quanto entrou esta semana?" }),
    ).toMatchObject({ response: expect.stringContaining("1.201,00") });
  }
  const { context } = fixture({ transactions: rows }, 100, 100);
  expect(
    await routeFinancialIntent({ ...context, text: "Quanto entrou esta semana?" }),
  ).toMatchObject({ intent: "query_error" });
});
it("A8 parcela atual ainda está pendente", async () => {
  const { context } = fixture({ commitments: [installment] });
  expect(
    await routeFinancialIntent({ ...context, text: "Quantas parcelas faltam?" }),
  ).toMatchObject({ response: expect.stringMatching(/33,34.*1 parcela.*33,34/) });
});
it("M1 libera descrição e bloqueia migração silenciosa de caixa", async () => {
  const cash = {
    ...tx,
    payment_method: "pix",
    card_id: null,
    occurred_at: "2026-12-01",
    created_at: "2026-12-01T12:00:00Z",
  };
  const { context, writes } = fixture({ cash_balance_settings: settings, transactions: [cash] });
  await call(updateManualTransaction, context, { ...cash, description: "Corrigido" });
  expect(writes).toEqual([{ description: "Corrigido" }]);
  await expect(
    call(updateManualTransaction, context, { ...cash, occurred_at: "2026-12-16" }),
  ).rejects.toThrow(/caixa/);
});
it("M4 nenhuma parcela negativa ou nula", () => {
  for (let n = 2; n <= 60; n++)
    for (let cents = n; cents < 300; cents += 7) {
      const row = { ...installment, installment_total: n, installment_total_amount: cents / 100 };
      const split = Array.from({ length: n }, (_, i) =>
        Math.round(100 * installmentAmountFor(row, i + 1)),
      );
      if (Math.min(...split) < 1 || split.reduce((a, b) => a + b, 0) !== cents)
        throw Error([n, cents, ...split].join(","));
    }
  expect(
    commitmentInputSchema.safeParse({
      tipo: "installment",
      descricao: "TV",
      valor: 0.001,
      valor_total: 0.01,
      total_parcelas: 3,
    }).success,
  ).toBe(false);
});
it("M5 distingue data de compra de próximo vencimento", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
  try {
    const { context, writes } = fixture();
    const reply = await routeFinancialIntent({
      ...context,
      text: "Comprei uma geladeira de 900 em 3x no dia 5",
    });
    expect(reply).toMatchObject({ response: expect.stringContaining("05/12/2026") });
    expect(writes[0]).toMatchObject({ first_charge_at: "2026-12-05" });
  } finally {
    vi.useRealTimers();
  }
});

it("M2 e M3 recusam páginas que mudam durante a leitura", async () => {
  const { db, context } = fixture({ transactions: many });
  db.rpc
    .mockResolvedValueOnce({ data: "1", error: null })
    .mockResolvedValueOnce({ data: "2", error: null });
  await expect(call(exportBackup, context)).rejects.toThrow(/mudaram/);
  db.rpc
    .mockResolvedValueOnce({ data: "2", error: null })
    .mockResolvedValueOnce({ data: { items: [], count: 0, total: 0 }, error: null } as never)
    .mockResolvedValueOnce({ data: "3", error: null });
  await expect(
    call(listFinancialHistory, context, {
      range: "month",
      search: "",
      category: "",
      kind: "all",
      offset: 0,
    }),
  ).rejects.toThrow(/atualizado/);
});
it("A3 não aplica uma ocorrência antiga à parcela seguinte", async () => {
  const { context, db } = fixture({ commitments: [installment] });
  await expect(
    call(payCommitment, context, { id: uid, period: "p2", date: "2026-11-23" }),
  ).rejects.toThrow(/ocorrência/);
  expect(db.rpc).not.toHaveBeenCalled();
});
it("A2 não escolhe uma de duas metas com o mesmo título para retirada", async () => {
  const { context, db } = fixture({
    goals: [
      { id: "1", title: "Viagem", created_at: "1" },
      { id: "2", title: "Viagem", created_at: "2" },
    ],
  });
  expect(
    await routeFinancialIntent({ ...context, text: "Retire 20 da meta Viagem" }),
  ).toMatchObject({ action: "ambiguous" });
  expect(db.rpc).not.toHaveBeenCalled();
});
it("M5 só avança o dia passado se foi pedido um vencimento e pergunta sobre duas datas", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
  try {
    const { context, writes } = fixture();
    await routeFinancialIntent({
      ...context,
      text: "Comprei uma geladeira de 900 em 3x com primeira parcela dia 5",
    });
    expect(writes[0]).toMatchObject({ first_charge_at: "2027-01-05" });
    expect(writes).toHaveLength(1);
    const reply = await routeFinancialIntent({
      ...context,
      text: "Comprei uma geladeira de 900 em 3x no dia 5, com primeira parcela dia 9",
    });
    expect(reply).toMatchObject({ action: "ambiguous" });
    expect(writes).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});
it("A1 não interpreta quantidade de dias como dinheiro quando falta a forma de pagamento", async () => {
  const { context, writes } = fixture({ transactions: [{ ...tx, amount: 35 }] });
  for (const text of [
    "Quanto gastei nos últimos 7 dias?",
    "Quanto gastei no Pix nos últimos 15 dias",
    "Quanto gastei nos últimos 30 dias no crédito?",
  ]) {
    expect(await routeFinancialIntent({ ...context, text })).toMatchObject({
      handled: true,
      skipLLM: true,
    });
  }
  expect(writes).toHaveLength(0);
});

it("exporta um JSON que pode ser validado e restaurado apenas pela mesma conta", async () => {
  const owner = crypto.randomUUID();
  const stamp = "2026-12-01T00:00:00+00:00";
  const rows = {
    transactions: [{ ...tx, user_id: owner, parceled: false, created_at: stamp }],
    credit_cards: [{ ...cards[0], user_id: owner, created_at: stamp, updated_at: stamp }],
  };
  const { context } = fixture(rows);
  const raw = JSON.stringify(await call(exportBackup, { ...context, userId: owner }));
  const valid = parseBackup(raw, owner);
  expect(valid.transactions[0]).toMatchObject(rows.transactions[0]!);
  const legacy = { ...valid, version: undefined, owner_id: undefined };
  expect(parseBackup(JSON.stringify(legacy), owner).transactions).toHaveLength(1);
  const rpc = vi.fn();
  for (const file of [
    { ...valid, version: 2 },
    { ...valid, owner_id: card },
    { ...legacy, transactions: [{ ...tx, user_id: card, created_at: stamp, parceled: false }] },
    { ...valid, transactions: [] },
    { ...valid, transactions: [{ ...rows.transactions[0], amount: -1 }] },
    { ...valid, transactions: [{ ...rows.transactions[0], occurred_at: "2026-02-30" }] },
    {
      ...valid,
      counts: { ...valid.counts, transactions: 2 },
      transactions: [...rows.transactions, ...rows.transactions],
    },
  ]) {
    expect(
      await restoreFinancialBackup({ rpc } as never, owner, JSON.stringify(file)),
    ).toMatchObject({ ok: false });
  }
  expect(rpc).not.toHaveBeenCalled();
  const plan = {
    revision: "1:abc",
    added: 2,
    skipped: 0,
    counts: { transactions: 1, credit_cards: 1 },
    applied: false,
  };
  rpc
    .mockResolvedValueOnce({ data: plan })
    .mockResolvedValueOnce({ data: { ...plan, applied: true } });
  expect(await restoreFinancialBackup({ rpc } as never, owner, raw)).toEqual({ ok: true, plan });
  expect(await restoreFinancialBackup({ rpc } as never, owner, raw, plan.revision)).toMatchObject({
    ok: true,
    plan: { applied: true },
  });
  expect(rpc.mock.calls).toEqual([
    ["restore_financial_backup", { p_backup: valid }],
    ["restore_financial_backup", { p_backup: valid, p_revision: plan.revision }],
  ]);
});
