import { describe, expect, it } from "vitest";
import {
  deriveAcceptedCardInvoicePaymentAmount,
  deriveCardInvoicePaymentSummary,
  recordCardInvoicePayment,
} from "@/lib/card-invoice-payment.server";

describe("partial card settlement read model", () => {
  it.each([
    [1000, 0, { remaining: 1000, overpaid: 0, status: "UNPAID" }],
    [1000, 400, { remaining: 600, overpaid: 0, status: "PARTIALLY_PAID" }],
    [1000, 1000, { remaining: 0, overpaid: 0, status: "PAID" }],
    [800, 1000, { remaining: 0, overpaid: 200, status: "ADJUSTMENT_REQUIRED" }],
    [0, 0, { remaining: 0, overpaid: 0, status: "EMPTY" }],
  ])("derives RM from gross=%s and paid=%s", (gross, paid, expected) => {
    expect(deriveCardInvoicePaymentSummary(gross, paid)).toMatchObject({
      gross,
      paid,
      ...expected,
    });
  });

  it("keeps cent precision without float comparisons", () => {
    expect(deriveCardInvoicePaymentSummary("1000.01", "400.00")).toEqual({
      gross: 1000.01,
      paid: 400,
      remaining: 600.01,
      overpaid: 0,
      status: "PARTIALLY_PAID",
    });
  });

  it("handles a new purchase after a fully paid invoice", () => {
    expect(deriveCardInvoicePaymentSummary(1200, 1000)).toMatchObject({
      remaining: 200,
      status: "PARTIALLY_PAID",
    });
  });

  it("exposes gross decrease as an adjustment, not a paid invoice", () => {
    expect(deriveCardInvoicePaymentSummary(800, 1000)).toMatchObject({
      remaining: 0,
      overpaid: 200,
      status: "ADJUSTMENT_REQUIRED",
    });
  });

  it.each([
    ["SPECIFIC_AMOUNT", 400, 400],
    ["REMAINING", undefined, 600],
  ] as const)("accepts a valid %s payment", (mode, requested, expected) => {
    expect(
      deriveAcceptedCardInvoicePaymentAmount(
        deriveCardInvoicePaymentSummary(1000, 400),
        mode,
        requested,
      ),
    ).toBe(expected);
  });

  it.each([0, -10, 601])("blocks unsafe specific payment %s", (requested) => {
    expect(() =>
      deriveAcceptedCardInvoicePaymentAmount(
        deriveCardInvoicePaymentSummary(1000, 400),
        "SPECIFIC_AMOUNT",
        requested,
      ),
    ).toThrow();
  });

  it("blocks new payment when the invoice is overpaid", () => {
    expect(() =>
      deriveAcceptedCardInvoicePaymentAmount(
        deriveCardInvoicePaymentSummary(800, 1000),
        "REMAINING",
      ),
    ).toThrow("pagamentos excedem");
  });
});

describe("partial card settlement operation contract", () => {
  function rpcStub(
    data: unknown = {
      settlementId: "settlement-1",
      acceptedAmount: 250,
      gross: 1000,
      paid: 650,
      remaining: 350,
      overpaid: 0,
      status: "PARTIALLY_PAID",
      idempotentReplay: false,
    },
  ) {
    const calls: Array<[string, unknown]> = [];
    const supabase = {
      rpc: async (name: string, args: unknown) => {
        calls.push([name, args]);
        return { data, error: null };
      },
    } as never;
    return { supabase, calls };
  }

  it("forwards a specific amount to the canonical RPC", async () => {
    const mock = rpcStub();
    await recordCardInvoicePayment(mock.supabase, {
      cardId: "card-1",
      billingDueDate: "2026-09-25",
      mode: "SPECIFIC_AMOUNT",
      requestedAmount: 250,
      idempotencyKey: "11111111-1111-1111-1111-111111111111",
    });
    expect(mock.calls[0]?.[1]).toMatchObject({
      p_mode: "SPECIFIC_AMOUNT",
      p_requested_amount: 250,
    });
  });

  it("targets the exact card and billing due date", async () => {
    const mock = rpcStub();
    await recordCardInvoicePayment(mock.supabase, {
      cardId: "card-target",
      billingDueDate: "2026-10-28",
      mode: "REMAINING",
      expectedRemaining: 600,
      idempotencyKey: "11111111-1111-1111-1111-111111111111",
    });
    expect(mock.calls[0]?.[1]).toMatchObject({
      p_card_id: "card-target",
      p_billing_due_date: "2026-10-28",
    });
  });

  it("preserves decimal strings for server-side monetary validation", async () => {
    const mock = rpcStub();
    await recordCardInvoicePayment(mock.supabase, {
      cardId: "card-1",
      billingDueDate: "2026-09-25",
      mode: "SPECIFIC_AMOUNT",
      requestedAmount: "250,50",
      idempotencyKey: "11111111-1111-1111-1111-111111111111",
    });
    expect(mock.calls[0]?.[1]).toMatchObject({ p_requested_amount: "250,50" });
  });

  it("requires an idempotency key before calling the database", async () => {
    const mock = rpcStub();
    await expect(
      recordCardInvoicePayment(mock.supabase, {
        cardId: "card-1",
        billingDueDate: "2026-09-25",
        mode: "REMAINING",
        expectedRemaining: 600,
        idempotencyKey: "",
      }),
    ).rejects.toThrow("idempotência");
    expect(mock.calls).toEqual([]);
  });

  it("returns a replay result from the canonical RPC", async () => {
    const mock = rpcStub({
      settlementId: "settlement-1",
      acceptedAmount: 250,
      gross: 1000,
      paid: 650,
      remaining: 350,
      overpaid: 0,
      status: "PARTIALLY_PAID",
      idempotentReplay: true,
    });
    await expect(
      recordCardInvoicePayment(mock.supabase, {
        cardId: "card-1",
        billingDueDate: "2026-09-25",
        mode: "SPECIFIC_AMOUNT",
        requestedAmount: 250,
        idempotencyKey: "11111111-1111-1111-1111-111111111111",
      }),
    ).resolves.toMatchObject({ idempotentReplay: true });
  });

  it.each([
    [null, "Pagamento não retornado"],
    [{}, "Resposta de pagamento inválida"],
    [{ settlementId: "settlement-1" }, "Resposta de pagamento inválida"],
  ])("rejects malformed RPC result %j", async (data, message) => {
    const mock = rpcStub(data);
    await expect(
      recordCardInvoicePayment(mock.supabase, {
        cardId: "card-1",
        billingDueDate: "2026-09-25",
        mode: "REMAINING",
        expectedRemaining: 600,
        idempotencyKey: "11111111-1111-1111-1111-111111111111",
      }),
    ).rejects.toThrow(message);
  });

  it("propagates database errors without attempting a legacy insert", async () => {
    const calls: unknown[] = [];
    const supabase = {
      rpc: async (...args: unknown[]) => {
        calls.push(args);
        return { data: null, error: new Error("CONCURRENT_STATE_CHANGED") };
      },
    } as never;
    await expect(
      recordCardInvoicePayment(supabase, {
        cardId: "card-1",
        billingDueDate: "2026-09-25",
        mode: "REMAINING",
        expectedRemaining: 600,
        idempotencyKey: "11111111-1111-1111-1111-111111111111",
      }),
    ).rejects.toThrow("CONCURRENT_STATE_CHANGED");
    expect(calls).toHaveLength(1);
  });

  it("passes server-derived payment modes and idempotency context to RPC", async () => {
    const calls: unknown[] = [];
    const supabase = {
      rpc: async (name: string, args: unknown) => {
        calls.push([name, args]);
        return {
          data: {
            settlementId: "settlement-1",
            acceptedAmount: 600,
            gross: 1000,
            paid: 1000,
            remaining: 0,
            overpaid: 0,
            status: "PAID",
            idempotentReplay: false,
          },
          error: null,
        };
      },
    } as never;
    await recordCardInvoicePayment(supabase, {
      cardId: "card-1",
      billingDueDate: "2026-09-25",
      mode: "REMAINING",
      expectedRemaining: 600,
      idempotencyKey: "11111111-1111-1111-1111-111111111111",
    });
    expect(calls).toEqual([
      [
        "record_card_invoice_payment",
        {
          p_card_id: "card-1",
          p_billing_due_date: "2026-09-25",
          p_mode: "REMAINING",
          p_requested_amount: null,
          p_expected_remaining: 600,
          p_idempotency_key: "11111111-1111-1111-1111-111111111111",
        },
      ],
    ]);
  });

  it("rejects a client-provided amount for remaining mode", async () => {
    await expect(
      recordCardInvoicePayment({} as never, {
        cardId: "card-1",
        billingDueDate: "2026-09-25",
        mode: "REMAINING",
        expectedRemaining: 600,
        requestedAmount: 600,
        idempotencyKey: "11111111-1111-1111-1111-111111111111",
      }),
    ).rejects.toThrow("deriva o valor");
  });

  it("requires an amount for specific mode", async () => {
    await expect(
      recordCardInvoicePayment({} as never, {
        cardId: "card-1",
        billingDueDate: "2026-09-25",
        mode: "SPECIFIC_AMOUNT",
        idempotencyKey: "11111111-1111-1111-1111-111111111111",
      }),
    ).rejects.toThrow("exige um valor");
  });
});

it("não pede quitação sem o saldo exibido", async () => {
  await expect(
    recordCardInvoicePayment({} as never, {
      cardId: "k",
      billingDueDate: "2026-08-28",
      mode: "REMAINING",
      idempotencyKey: "op",
    }),
  ).rejects.toThrow(/confirme o saldo/);
});
