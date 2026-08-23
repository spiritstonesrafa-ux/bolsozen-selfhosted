import type { AuthedClient } from "@/lib/finance.server";
import { listCreditCards, type CreditCard } from "@/lib/credit-cards.server";
import { projectedInvoiceForNextRelevantDate } from "@/lib/projected-invoice.server";
import {
  deriveCardInvoicePaymentSummary,
  type CardInvoicePaymentStatus,
} from "@/lib/card-invoice-payment.server";
import { getLocalDateString } from "@/lib/local-date";

export type PayableInvoiceStatus = CardInvoicePaymentStatus;

export type PayableInvoice = {
  cardId: string;
  cardName: string;
  cardActive: boolean;
  billingDueDate: string;
  grossAmount: number;
  paidAmount: number;
  remainingAmount: number;
  overpaidAmount: number;
  status: PayableInvoiceStatus;
  transactionCount: number;
};

export async function getPayableInvoices(
  supabase: AuthedClient,
  userId: string,
  today = getLocalDateString(),
): Promise<PayableInvoice[]> {
  const cards = await listCreditCards(supabase, { includeInactive: true });
  const invoices = await Promise.all(
    cards.map(async (card) => {
      const projected = await projectedInvoiceForNextRelevantDate(supabase, userId, card, today);
      if (!projected.targetDueDate || projected.amount <= 0) return null;
      const settlementsResult = await supabase
        .from("card_settlements")
        .select("amount")
        .eq("user_id", userId)
        .eq("card_id", card.id)
        .eq("billing_due_date", projected.targetDueDate);
      if (settlementsResult.error) throw settlementsResult.error;
      const paidAmount = (settlementsResult.data ?? []).reduce(
        (sum, settlement) => sum + Number(settlement.amount),
        0,
      );
      const summary = deriveCardInvoicePaymentSummary(projected.amount, paidAmount);
      return {
        cardId: card.id,
        cardName: card.name,
        cardActive: card.active,
        billingDueDate: projected.targetDueDate,
        grossAmount: summary.gross,
        paidAmount: summary.paid,
        remainingAmount: summary.remaining,
        overpaidAmount: summary.overpaid,
        status: summary.status,
        transactionCount: projected.transactionCount,
      } satisfies PayableInvoice;
    }),
  );
  return invoices.filter((invoice): invoice is PayableInvoice => invoice !== null);
}

export function payableInvoiceSummary(invoices: PayableInvoice[]) {
  return {
    invoices,
    payableTotal: invoices
      .filter((invoice) => invoice.status !== "ADJUSTMENT_REQUIRED")
      .reduce((sum, invoice) => sum + invoice.remainingAmount, 0),
    attentionTotal: invoices
      .filter((invoice) => invoice.status === "ADJUSTMENT_REQUIRED")
      .reduce((sum, invoice) => sum + invoice.overpaidAmount, 0),
  };
}

export function summarizeInvoiceCards(
  invoices: PayableInvoice[],
): Pick<CreditCard, "id" | "name">[] {
  return invoices.map((invoice) => ({ id: invoice.cardId, name: invoice.cardName }));
}
