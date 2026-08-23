import { describe, expect, it } from "vitest";
import { PaymentDomainError, validatePaymentSelection } from "@/lib/payment-methods";

describe("payment method domain", () => {
  it.each([
    [{ kind: "expense", paymentMethod: null, cardId: null }],
    [{ kind: "expense", paymentMethod: "pix", cardId: null }],
    [{ kind: "expense", paymentMethod: "cash", cardId: null }],
    [{ kind: "income", paymentMethod: "debit_card", cardId: null }],
  ])("accepts legacy and non-credit selections", (input) => {
    expect(validatePaymentSelection(input as never)).toMatchObject(input);
  });

  it("requires a card for credit", () => {
    expect(() =>
      validatePaymentSelection({ kind: "expense", paymentMethod: "credit_card", cardId: null }),
    ).toThrowError(PaymentDomainError);
  });

  it.each(["pix", "cash", "debit_card"] as const)("rejects a card with %s", (paymentMethod) => {
    expect(() =>
      validatePaymentSelection({
        kind: "expense",
        paymentMethod,
        cardId: "00000000-0000-0000-0000-000000000001",
      }),
    ).toThrowError(PaymentDomainError);
  });

  it("rejects a card attached to income", () => {
    expect(() =>
      validatePaymentSelection({
        kind: "income",
        paymentMethod: "credit_card",
        cardId: "00000000-0000-0000-0000-000000000001",
      }),
    ).toThrowError(PaymentDomainError);
  });
});
