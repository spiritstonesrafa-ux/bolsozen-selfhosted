import { z } from "zod";
import type { AuthedClient } from "@/lib/finance.server";
import { getOwnedCreditCard, type CreditCard } from "@/lib/credit-cards.server";
import {
  deriveCardInvoicePaymentSummary,
  type CardInvoicePaymentStatus,
} from "@/lib/card-invoice-payment.server";
import type { PaymentMethod } from "@/lib/payment-methods";

const civilDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "A data da fatura deve estar no formato YYYY-MM-DD.")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "A data da fatura é inválida.");

export const cardInvoiceRequestSchema = z.object({
  cardId: z.string().uuid(),
  billingDueDate: civilDateSchema,
});

export type CardInvoiceRequest = z.infer<typeof cardInvoiceRequestSchema>;

export type CardInvoiceCharge = {
  id: string;
  transactionId: string;
  occurredAt: string;
  description: string;
  category: string;
  amount: number;
  paymentMethod: PaymentMethod;
  billingClosingDate: string;
  billingDueDate: string;
  installment: {
    current: number;
    total: number;
    totalAmount: number | null;
  } | null;
};

export type CardInvoiceSettlement = {
  id: string;
  cardId: string;
  billingDueDate: string;
  amount: number;
  paidAt: string;
};

export type CardInvoiceReadModel = {
  card: Pick<CreditCard, "id" | "name" | "active" | "closingDay" | "dueDay">;
  cycle: {
    billingClosingDate: string | null;
    billingDueDate: string;
  };
  summary: {
    gross: number;
    paid: number;
    remaining: number;
    overpaid: number;
    status: CardInvoicePaymentStatus;
    chargeCount: number;
    settlementCount: number;
  };
  charges: CardInvoiceCharge[];
  settlements: CardInvoiceSettlement[];
};

type TransactionRow = {
  id: string;
  amount: number | string;
  category: string;
  description: string;
  occurred_at: string;
  created_at: string;
  payment_method: PaymentMethod;
  card_id: string;
  billing_closing_date: string;
  billing_due_date: string;
  parceled: boolean;
  installment_number: number | null;
  installment_total: number | null;
  installment_total_amount: number | string | null;
};

type SettlementRow = {
  id: string;
  card_id: string;
  billing_due_date: string;
  amount: number | string;
  paid_at: string;
};

const TRANSACTION_SELECT =
  "id, amount, category, description, occurred_at, created_at, payment_method, card_id, billing_closing_date, billing_due_date, parceled, installment_number, installment_total, installment_total_amount";
const SETTLEMENT_SELECT = "id, card_id, billing_due_date, amount, paid_at";

function moneyNumber(value: number | string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Valor de fatura inválido.");
  return amount;
}

function installmentFor(row: TransactionRow): CardInvoiceCharge["installment"] {
  if (!row.parceled && row.installment_number == null && row.installment_total == null) {
    return null;
  }
  if (
    row.installment_number == null ||
    row.installment_total == null ||
    row.installment_number < 1 ||
    row.installment_total < row.installment_number
  ) {
    throw new Error("Parcela de fatura inválida.");
  }
  return {
    current: row.installment_number,
    total: row.installment_total,
    totalAmount:
      row.installment_total_amount == null ? null : moneyNumber(row.installment_total_amount),
  };
}

function mapCharge(row: TransactionRow): CardInvoiceCharge {
  return {
    id: row.id,
    transactionId: row.id,
    occurredAt: row.occurred_at,
    description: row.description,
    category: row.category,
    amount: moneyNumber(row.amount),
    paymentMethod: row.payment_method,
    billingClosingDate: row.billing_closing_date,
    billingDueDate: row.billing_due_date,
    installment: installmentFor(row),
  };
}

function mapSettlement(row: SettlementRow): CardInvoiceSettlement {
  return {
    id: row.id,
    cardId: row.card_id,
    billingDueDate: row.billing_due_date,
    amount: moneyNumber(row.amount),
    paidAt: row.paid_at,
  };
}

function assertOneHistoricalClosingDate(charges: CardInvoiceCharge[]): string | null {
  const dates = [...new Set(charges.map((charge) => charge.billingClosingDate))];
  if (dates.length > 1) throw new Error("Ciclo de fatura inconsistente.");
  return dates[0] ?? null;
}

/**
 * Loads one authenticated card invoice without creating a second billing rule.
 * The persisted transaction due-date snapshot is the historical cycle key.
 */
export async function loadCardInvoice(
  supabase: AuthedClient,
  userId: string,
  input: CardInvoiceRequest,
): Promise<CardInvoiceReadModel> {
  const request = cardInvoiceRequestSchema.parse(input);
  const card = await getOwnedCreditCard(supabase, userId, request.cardId, {
    requireActive: false,
  });

  const [transactionsResult, settlementsResult] = await Promise.all([
    supabase
      .from("transactions")
      .select(TRANSACTION_SELECT)
      .eq("user_id", userId)
      .eq("card_id", request.cardId)
      .eq("billing_due_date", request.billingDueDate)
      .eq("kind", "expense")
      .eq("payment_method", "credit_card")
      .order("occurred_at", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false }),
    supabase
      .from("card_settlements")
      .select(SETTLEMENT_SELECT)
      .eq("user_id", userId)
      .eq("card_id", request.cardId)
      .eq("billing_due_date", request.billingDueDate)
      .order("paid_at", { ascending: false })
      .order("id", { ascending: false }),
  ]);
  if (transactionsResult.error) throw transactionsResult.error;
  if (settlementsResult.error) throw settlementsResult.error;

  const charges = ((transactionsResult.data ?? []) as unknown as TransactionRow[]).map(mapCharge);
  const settlements = ((settlementsResult.data ?? []) as unknown as SettlementRow[]).map(
    mapSettlement,
  );
  const summary = deriveCardInvoicePaymentSummary(
    charges.reduce((sum, charge) => sum + charge.amount, 0),
    settlements.reduce((sum, settlement) => sum + settlement.amount, 0),
  );

  return {
    card: {
      id: card.id,
      name: card.name,
      active: card.active,
      closingDay: card.closingDay,
      dueDay: card.dueDay,
    },
    cycle: {
      billingClosingDate: assertOneHistoricalClosingDate(charges),
      billingDueDate: request.billingDueDate,
    },
    summary: {
      ...summary,
      chargeCount: charges.length,
      settlementCount: settlements.length,
    },
    charges,
    settlements,
  };
}
