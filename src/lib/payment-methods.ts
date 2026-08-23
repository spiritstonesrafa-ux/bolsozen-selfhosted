import { z } from "zod";

export const PAYMENT_METHODS = ["pix", "cash", "debit_card", "credit_card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const paymentMethodSchema = z.enum(PAYMENT_METHODS);

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  pix: "Pix",
  cash: "Dinheiro",
  debit_card: "Débito",
  credit_card: "Crédito",
};

export const paymentSelectionSchema = z.object({
  kind: z.enum(["income", "expense"]).default("expense"),
  paymentMethod: paymentMethodSchema.nullable().optional(),
  cardId: z.string().uuid().nullable().optional(),
});

export type PaymentSelection = z.infer<typeof paymentSelectionSchema>;

export class PaymentDomainError extends Error {
  constructor(
    public readonly code:
      "INVALID_PAYMENT_METHOD" | "CARD_REQUIRED_FOR_CREDIT" | "CARD_NOT_ALLOWED_FOR_PAYMENT_METHOD",
    message: string,
  ) {
    super(message);
    this.name = "PaymentDomainError";
  }
}

/** Enforces the same relationship as the database CHECK before any query. */
export function validatePaymentSelection(input: PaymentSelection): PaymentSelection {
  const parsed = paymentSelectionSchema.parse(input);
  if (parsed.paymentMethod === "credit_card" && !parsed.cardId) {
    throw new PaymentDomainError(
      "CARD_REQUIRED_FOR_CREDIT",
      "Selecione o cartão usado no pagamento.",
    );
  }
  if (parsed.paymentMethod !== "credit_card" && parsed.cardId) {
    throw new PaymentDomainError(
      "CARD_NOT_ALLOWED_FOR_PAYMENT_METHOD",
      "Cartão só pode ser informado para pagamentos no crédito.",
    );
  }
  if (parsed.kind === "income" && parsed.cardId) {
    throw new PaymentDomainError(
      "CARD_NOT_ALLOWED_FOR_PAYMENT_METHOD",
      "Receitas não podem ser associadas a cartão de crédito.",
    );
  }
  return parsed;
}
