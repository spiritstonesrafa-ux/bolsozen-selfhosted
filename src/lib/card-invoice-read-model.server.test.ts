import { describe, expect, it } from "vitest";
import { loadCardInvoice, type CardInvoiceReadModel } from "@/lib/card-invoice-read-model.server";

const cardRow = {
  id: "11111111-1111-4111-8111-111111111111",
  user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Nubank",
  active: true,
  closing_day: 20,
  due_day: 28,
  created_at: "2026-08-01T00:00:00Z",
  updated_at: "2026-08-01T00:00:00Z",
};

const transaction = (overrides: Record<string, unknown> = {}) => ({
  id: "22222222-2222-4222-8222-222222222222",
  user_id: cardRow.user_id,
  amount: "100.00",
  category: "Mercado",
  description: "Compra",
  occurred_at: "2026-08-10",
  created_at: "2026-08-10T12:00:00Z",
  payment_method: "credit_card",
  card_id: cardRow.id,
  billing_closing_date: "2026-08-20",
  billing_due_date: "2026-08-28",
  parceled: false,
  installment_number: null,
  installment_total: null,
  installment_total_amount: null,
  commitment_id: null,
  ...overrides,
});

const settlement = (overrides: Record<string, unknown> = {}) => ({
  id: "33333333-3333-4333-8333-333333333333",
  user_id: cardRow.user_id,
  card_id: cardRow.id,
  billing_due_date: "2026-08-28",
  amount: "40.00",
  paid_at: "2026-08-22T12:00:00Z",
  ...overrides,
});

function query<T>(data: T, calls: string[]) {
  const chain: Record<string, unknown> = {};
  const method =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(`${name}:${args.map(String).join(",")}`);
      return chain;
    };
  for (const name of ["select", "eq", "order", "range"]) chain[name] = method(name);
  chain["maybeSingle"] = () => Promise.resolve({ data, error: null });
  chain["then"] = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data, error: null }).then(resolve);
  return chain;
}

function supabaseStub(options: {
  transactions?: readonly unknown[];
  settlements?: readonly unknown[];
  card?: unknown;
}) {
  const calls: string[] = [];
  return {
    calls,
    supabase: {
      from(table: string) {
        calls.push(`from:${table}`);
        if (table === "credit_cards")
          return query(options.card === undefined ? cardRow : options.card, calls);
        if (table === "transactions") return query(options.transactions ?? [], calls);
        if (table === "card_settlements") return query(options.settlements ?? [], calls);
        throw new Error(`unexpected table ${table}`);
      },
    } as never,
  };
}

const request = {
  cardId: cardRow.id,
  billingDueDate: "2026-08-28",
};

describe("card invoice read model", () => {
  it("exports the loader for the future invoice route", () => {
    expect(loadCardInvoice).toBeTypeOf("function");
  });

  it("returns one simple charge and canonical totals", async () => {
    const stub = supabaseStub({ transactions: [transaction()], settlements: [] });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(result.summary).toMatchObject({
      gross: 100,
      paid: 0,
      remaining: 100,
      status: "UNPAID",
      chargeCount: 1,
      settlementCount: 0,
    });
    expect(result.charges[0]).toMatchObject({ transactionId: transaction().id, amount: 100 });
    expect(result.settlements).toEqual([]);
  });

  it("keeps only the selected card and cycle", async () => {
    const stub = supabaseStub({
      transactions: [
        transaction(),
        transaction({
          id: "44444444-4444-4444-8444-444444444444",
          card_id: "55555555-5555-4555-8555-555555555555",
        }),
      ],
    });
    await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(stub.calls).toContain("eq:card_id," + cardRow.id);
    expect(stub.calls).toContain("eq:billing_due_date,2026-08-28");
    expect(stub.calls.filter((call) => call === "from:transactions")).toHaveLength(1);
  });

  it("supports multiple charges and deterministic ordering", async () => {
    const rows = [
      transaction({ id: "66666666-6666-4666-8666-666666666666", occurred_at: "2026-08-11" }),
      transaction({ id: "77777777-7777-4777-8777-777777777777", occurred_at: "2026-08-12" }),
    ];
    const stub = supabaseStub({ transactions: rows });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(result.summary.gross).toBe(200);
    expect(result.charges.map((charge) => charge.occurredAt)).toEqual(["2026-08-11", "2026-08-12"]);
    expect(stub.calls.some((call) => call.startsWith("order:occurred_at,"))).toBe(true);
    expect(stub.calls.some((call) => call.startsWith("order:created_at,"))).toBe(true);
    expect(stub.calls.some((call) => call.startsWith("order:id,"))).toBe(true);
  });

  it("represents a parcel without adding the original total", async () => {
    const stub = supabaseStub({
      transactions: [
        transaction({
          amount: "100.01",
          parceled: true,
          installment_number: 2,
          installment_total: 6,
          installment_total_amount: "600.01",
        }),
      ],
    });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(result.summary.gross).toBe(100.01);
    expect(result.charges[0]?.installment).toEqual({ current: 2, total: 6, totalAmount: 600.01 });
  });

  it("preserves cent precision", async () => {
    const stub = supabaseStub({
      transactions: [transaction({ amount: "100.01" })],
      settlements: [settlement({ amount: "40.00" })],
    });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(result.summary).toMatchObject({ gross: 100.01, paid: 40, remaining: 60.01 });
  });

  it.each([
    [[], [], "EMPTY", 0, 0, 0],
    [[transaction()], [settlement()], "PARTIALLY_PAID", 100, 40, 60],
    [[transaction()], [settlement({ amount: "100.00" })], "PAID", 100, 100, 0],
    [
      [transaction({ amount: "80.00" })],
      [settlement({ amount: "100.00" })],
      "ADJUSTMENT_REQUIRED",
      80,
      100,
      0,
    ],
  ] as const)(
    "derives %s state without double-count",
    async (transactions, settlements, status, gross, paid, remaining) => {
      const stub = supabaseStub({ transactions, settlements });
      const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
      expect(result.summary).toMatchObject({ status, gross, paid, remaining });
      expect(result.summary.chargeCount).toBe(transactions.length);
      expect(result.summary.settlementCount).toBe(settlements.length);
    },
  );

  it("keeps settlements separate from charges", async () => {
    const stub = supabaseStub({ transactions: [transaction()], settlements: [settlement()] });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(result.charges).toHaveLength(1);
    expect(result.settlements).toHaveLength(1);
    expect(result.summary.gross).toBe(100);
    expect(result.summary.paid).toBe(40);
  });

  it("preserves historical snapshots and card state", async () => {
    const stub = supabaseStub({
      card: { ...cardRow, active: false, closing_day: 18, due_day: 25 },
      transactions: [transaction()],
    });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(result.card).toMatchObject({ active: false, closingDay: 18, dueDay: 25 });
    expect(result.cycle).toMatchObject({
      billingClosingDate: "2026-08-20",
      billingDueDate: "2026-08-28",
    });
  });

  it("returns a valid empty invoice for a consultable cycle", async () => {
    const stub = supabaseStub({ transactions: [], settlements: [] });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(result.summary).toMatchObject({ status: "EMPTY", gross: 0, paid: 0, remaining: 0 });
    expect(result.cycle).toMatchObject({
      billingDueDate: request.billingDueDate,
      billingClosingDate: null,
    });
  });

  it.each([
    ["bad-card", request.billingDueDate],
    [request.cardId, "2026-02-30"],
  ])("rejects invalid request %s", async (cardId, billingDueDate) => {
    const stub = supabaseStub({});
    await expect(
      loadCardInvoice(stub.supabase, cardRow.user_id, { cardId, billingDueDate }),
    ).rejects.toThrow();
  });

  it("hides a card that is not owned through the existing not-found convention", async () => {
    const stub = supabaseStub({ card: null });
    await expect(loadCardInvoice(stub.supabase, cardRow.user_id, request)).rejects.toMatchObject({
      code: "CARD_NOT_FOUND",
    });
  });

  it("applies explicit account scope to every child query", async () => {
    const stub = supabaseStub({ transactions: [], settlements: [] });
    await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(stub.calls.filter((call) => call === `eq:user_id,${cardRow.user_id}`)).toHaveLength(3);
    expect(stub.calls).toContain(`eq:user_id,${cardRow.user_id}`);
  });

  it("returns a plain serializable object", async () => {
    const stub = supabaseStub({ transactions: [transaction()], settlements: [settlement()] });
    const result = await loadCardInvoice(stub.supabase, cardRow.user_id, request);
    expect(JSON.parse(JSON.stringify(result)) as CardInvoiceReadModel).toEqual(result);
  });
});

it("opens charges from February and March sharing the first valid due date", async () => {
  const transactions = ["2026-02-28", "2026-03-30"].map((closing, i) =>
    transaction({
      id: String(i),
      billing_closing_date: closing,
      billing_due_date: "2026-03-31",
      amount: i ? 0.1 : 0.2,
    }),
  );
  const stub = supabaseStub({ transactions });
  const model = await loadCardInvoice(stub.supabase, cardRow.user_id, {
    cardId: cardRow.id,
    billingDueDate: "2026-03-31",
  });
  expect(model.summary.gross).toBe(0.3);
  expect(model.cycle.billingClosingDate).toBeNull();
  expect(model.charges).toHaveLength(2);
});
