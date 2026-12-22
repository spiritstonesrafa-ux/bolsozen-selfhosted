import type { AuthedClient } from "@/lib/finance.server";
import { type CreditCard } from "@/lib/credit-cards.server";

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
  overdue: boolean;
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
  // The RPC derives ownership from auth.uid(), including inactive cards.
  if (!userId) throw new Error("Usuário ausente.");
  const { data, error } = await supabase.rpc("invoice_balances");
  if (error || !Array.isArray(data)) throw new Error(error?.message ?? "Faturas indisponíveis.");
  const rows = data as Array<{
    card_id: string;
    name: string;
    active: boolean;
    due: string;
    gross: number;
    paid: number;
    quantity: number;
  }>;
  return rows.map((row) => {
    const summary = deriveCardInvoicePaymentSummary(row.gross, row.paid);
    return {
      cardId: row.card_id,
      cardName: row.name,
      cardActive: row.active,
      billingDueDate: row.due,
      overdue: row.due < today && summary.remaining > 0,
      grossAmount: summary.gross,
      paidAmount: summary.paid,
      remainingAmount: summary.remaining,
      overpaidAmount: summary.overpaid,
      status: summary.status,
      transactionCount: row.quantity,
    };
  });
}

export function payableInvoiceSummary(invoices: PayableInvoice[]) {
  return {
    invoices,
    payableTotal:
      invoices
        .filter((invoice) => invoice.status !== "ADJUSTMENT_REQUIRED")
        .reduce((sum, invoice) => sum + Math.round(invoice.remainingAmount * 100), 0) / 100,
    attentionTotal:
      invoices
        .filter((invoice) => invoice.status === "ADJUSTMENT_REQUIRED")
        .reduce((sum, invoice) => sum + Math.round(invoice.overpaidAmount * 100), 0) / 100,
  };
}

export function summarizeInvoiceCards(
  invoices: PayableInvoice[],
): Pick<CreditCard, "id" | "name">[] {
  return invoices.map((invoice) => ({ id: invoice.cardId, name: invoice.cardName }));
}
