import type { AuthedClient } from "@/lib/finance.server";

export type CardInvoicePaymentMode = "SPECIFIC_AMOUNT" | "REMAINING";
export type CardInvoicePaymentStatus =
  "UNPAID" | "PARTIALLY_PAID" | "PAID" | "ADJUSTMENT_REQUIRED" | "EMPTY";

export type CardInvoicePaymentSummary = {
  gross: number;
  paid: number;
  remaining: number;
  overpaid: number;
  status: CardInvoicePaymentStatus;
};

export type CardInvoicePaymentRequest = {
  cardId: string;
  billingDueDate: string;
  mode: CardInvoicePaymentMode;
  requestedAmount?: number | string;
  expectedRemaining?: number | null;
  idempotencyKey: string;
};

export type CardInvoicePaymentResult = CardInvoicePaymentSummary & {
  settlementId: string;
  acceptedAmount: number;
  idempotentReplay: boolean;
};

function cents(value: number | string): number {
  const text = String(value).trim().replace(",", ".");
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) throw new Error("Valor monetário inválido.");
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const [whole, fraction = ""] = unsigned.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(result)) throw new Error("Valor monetário fora do limite seguro.");
  return negative ? -result : result;
}

function money(value: number): number {
  return value / 100;
}

export function deriveCardInvoicePaymentSummary(
  grossValue: number | string,
  paidValue: number | string,
): CardInvoicePaymentSummary {
  const gross = cents(grossValue);
  const paid = cents(paidValue);
  if (gross < 0 || paid < 0) throw new Error("Totais financeiros inválidos.");
  const remaining = Math.max(gross - paid, 0);
  const overpaid = Math.max(paid - gross, 0);
  const status: CardInvoicePaymentStatus =
    gross === 0 && paid === 0
      ? "EMPTY"
      : paid > gross
        ? "ADJUSTMENT_REQUIRED"
        : paid === 0
          ? "UNPAID"
          : paid < gross
            ? "PARTIALLY_PAID"
            : "PAID";
  return {
    gross: money(gross),
    paid: money(paid),
    remaining: money(remaining),
    overpaid: money(overpaid),
    status,
  };
}

export function deriveAcceptedCardInvoicePaymentAmount(
  summary: CardInvoicePaymentSummary,
  mode: CardInvoicePaymentMode,
  requestedAmount?: number | string,
): number {
  if (summary.status === "ADJUSTMENT_REQUIRED") {
    throw new Error("Fatura em ajuste: pagamentos excedem o total.");
  }
  if (summary.remaining <= 0) throw new Error("Não há saldo de fatura para registrar.");
  if (mode === "REMAINING") {
    if (requestedAmount != null) throw new Error("Pagamento restante deriva o valor no servidor.");
    return summary.remaining;
  }
  if (requestedAmount == null) throw new Error("Pagamento específico exige um valor.");
  const requestedCents = cents(requestedAmount);
  const remainingCents = cents(summary.remaining);
  if (requestedCents <= 0 || requestedCents > remainingCents) {
    throw new Error("O valor excede o saldo restante da fatura.");
  }
  return money(requestedCents);
}

function parseRpcResult(data: unknown): CardInvoicePaymentResult {
  if (!data || typeof data !== "object") throw new Error("Pagamento não retornado pelo domínio.");
  const row = data as Record<string, unknown>;
  const result = {
    settlementId: String(row["settlementId"] ?? ""),
    acceptedAmount: Number(row["acceptedAmount"]),
    gross: Number(row["gross"]),
    paid: Number(row["paid"]),
    remaining: Number(row["remaining"]),
    overpaid: Number(row["overpaid"]),
    status: row["status"] as CardInvoicePaymentStatus,
    idempotentReplay: row["idempotentReplay"] === true,
  } satisfies CardInvoicePaymentResult;
  if (!result.settlementId || !Number.isFinite(result.acceptedAmount)) {
    throw new Error("Resposta de pagamento inválida.");
  }
  return result;
}

/**
 * Records one settlement event through the transactional database domain.
 * The database derives ownership, gross, paid and remaining under a scoped lock.
 */
export async function recordCardInvoicePayment(
  supabase: AuthedClient,
  request: CardInvoicePaymentRequest,
): Promise<CardInvoicePaymentResult> {
  if (request.mode === "SPECIFIC_AMOUNT" && request.requestedAmount == null) {
    throw new Error("Pagamento específico exige um valor.");
  }
  if (request.mode === "REMAINING" && request.requestedAmount != null) {
    throw new Error("Pagamento restante deriva o valor no servidor.");
  }
  if (!request.idempotencyKey) throw new Error("Chave de idempotência necessária.");

  if (
    request.mode === "REMAINING" &&
    (request.expectedRemaining == null || cents(request.expectedRemaining) <= 0)
  )
    throw new Error("Atualize a fatura e confirme o saldo restante.");
  const { data, error } = await supabase.rpc("record_card_invoice_payment", {
    p_card_id: request.cardId,
    p_billing_due_date: request.billingDueDate,
    p_mode: request.mode,
    p_requested_amount: request.requestedAmount ?? null,
    p_expected_remaining: request.expectedRemaining ?? null,
    p_idempotency_key: request.idempotencyKey ?? null,
  });
  if (error) throw new Error(error.message);
  return parseRpcResult(data);
}
