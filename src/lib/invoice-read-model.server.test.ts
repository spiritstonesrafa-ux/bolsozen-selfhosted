import { describe, expect, it } from "vitest";
import { deriveCardInvoicePaymentSummary } from "@/lib/card-invoice-payment.server";
import { payableInvoiceSummary, type PayableInvoice } from "@/lib/invoice-read-model.server";

const invoice = (overrides: Partial<PayableInvoice> = {}): PayableInvoice => ({
  cardId: "card-1",
  cardName: "Nubank",
  cardActive: true,
  overdue: false,
  billingDueDate: "2026-09-25",
  grossAmount: 1000,
  paidAmount: 0,
  remainingAmount: 1000,
  overpaidAmount: 0,
  status: "UNPAID",
  transactionCount: 1,
  ...overrides,
});

describe("invoice UI read model", () => {
  it.each([
    [1000, 0, "UNPAID"],
    [1000, 400, "PARTIALLY_PAID"],
    [1000, 1000, "PAID"],
    [800, 1000, "ADJUSTMENT_REQUIRED"],
    [0, 0, "EMPTY"],
  ] as const)("UI%02d derives status", (gross, paid, status) => {
    expect(deriveCardInvoicePaymentSummary(gross, paid)).toMatchObject({ status });
  });

  it("aggregates remaining instead of gross", () => {
    const result = payableInvoiceSummary([
      invoice({ remainingAmount: 600, paidAmount: 400, status: "PARTIALLY_PAID" }),
      invoice({
        cardId: "card-2",
        cardName: "XP",
        grossAmount: 300,
        paidAmount: 300,
        remainingAmount: 0,
        status: "PAID",
      }),
      invoice({ cardId: "card-3", cardName: "MP", grossAmount: 250, remainingAmount: 250 }),
    ]);
    expect(result.payableTotal).toBe(850);
  });

  it("reports overpaid amount separately", () => {
    const result = payableInvoiceSummary([
      invoice({
        grossAmount: 800,
        paidAmount: 1000,
        remainingAmount: 0,
        overpaidAmount: 200,
        status: "ADJUSTMENT_REQUIRED",
      }),
    ]);
    expect(result.payableTotal).toBe(0);
    expect(result.attentionTotal).toBe(200);
  });
});
