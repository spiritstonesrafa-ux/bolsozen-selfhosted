import { getPayableInvoices, payableInvoiceSummary } from "./invoice-read-model.server";
import { readOrderedPages } from "./read-pages.server";
import type { AuthedClient } from "@/lib/finance.server";

import { listCreditCards, type CreditCard } from "@/lib/credit-cards.server";
import {
  deriveCardInvoicePaymentSummary,
  recordCardInvoicePayment,
  type CardInvoicePaymentMode,
} from "@/lib/card-invoice-payment.server";
import { findCardsByReference, projectedInvoiceForDueDate } from "@/lib/projected-invoice.server";
import { extractFinancialAmount } from "@/lib/financial-value-parser.server";

import { isPendingCancellation, wasPendingActionSuperseded } from "@/lib/pending-action-safety";
import { isAggregateCardPayableQuery } from "@/lib/financial-invoice-intent.server";

export type ConversationMessage = {
  role: "user" | "assistant";
  text: string;
  metadata?: unknown;
};

export type SettlementIntent =
  | "settle_card_invoice"
  | "query_card_invoice_payment"
  | "query_card_invoice_payment_amount"
  | "query_card_invoice_remaining"
  | "query_card_invoice_status";

export type SettlementIntentResult = {
  handled: true;
  intent: SettlementIntent;
  action: "query" | "clarification" | "confirmation" | "write" | "cancelled";
  response: string;
  data: {
    mode?: CardInvoicePaymentMode;
    requestedAmount?: number | null;
    cardId?: string;
    billingDueDate?: string;
    idempotencyKey?: string;
  };
  skipLLM: true;
};

type Candidate = {
  card: CreditCard;
  dueDate: string;
  summary: ReturnType<typeof deriveCardInvoicePaymentSummary>;
  transactionCount: number;
};

type PendingSettlement = {
  source: string;
  idempotencyKey: string;
  cardId?: string;
  billingDueDate?: string;
};

type RecentSettlementContext = {
  source: string;
  cardId?: string;
  billingDueDate?: string;
};

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function dateLabel(value: string): string {
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

function result(
  intent: SettlementIntent,
  action: SettlementIntentResult["action"],
  response: string,
  data: SettlementIntentResult["data"] = {},
): SettlementIntentResult {
  return { handled: true, intent, action, response, data, skipLLM: true };
}

function isConfirmation(text: string): boolean {
  return /^(?:sim|s[ií]m|confirmo|pode registrar|pode pagar|registra|registre)[.! ]*$/i.test(
    text.trim(),
  );
}

function isPaymentQuery(folded: string): boolean {
  return /\b(?:est[aá]\s+paga|j[aá]\s+paguei|quanto\s+(?:j[aá]\s+)?paguei|quanto\s+(?:ainda\s+)?falta|quanto\s+(?:est[aá]|fica)|pagamento\s+registrado)\b/.test(
    folded,
  );
}

function hasCardInvoiceReference(folded: string): boolean {
  return /\b(fatura|cart[aã]o|cartoes|cartões)\b/.test(folded);
}

function hasInvoiceObligationReference(folded: string): boolean {
  return (
    /\b(?:fatura|faturas)\b/.test(folded) ||
    /\b(?:da|do|de)\s+cart[aã]o\b/.test(folded) ||
    /\b(?:meu|minha)\s+cart[aã]o\b/.test(folded)
  );
}

function hasCompletedPaymentVerb(folded: string): boolean {
  return /\b(?:paguei|quitei|abati)\b/.test(folded);
}

function isShortPaymentFollowUp(text: string): boolean {
  return /^paguei\s+(?:mais\s+)?(?:r\$\s*)?\d[\d.,]*(?:\s+reais?)?[.! ]*$/i.test(text.trim());
}

function settlementContextMetadata(
  metadata: unknown,
): Omit<RecentSettlementContext, "source"> | null {
  if (!metadata || typeof metadata !== "object") return null;
  const value = metadata as Record<string, unknown>;
  const cardId = value["settlementCardId"];
  const billingDueDate = value["settlementBillingDueDate"];
  if (typeof cardId !== "string" || typeof billingDueDate !== "string") return null;
  return { cardId, billingDueDate };
}

function requestedDay(folded: string): number | null {
  const match = folded.match(/\bvence(?:m|u)?\s+(?:dia\s+)?(\d{1,2})\b/);
  if (!match) return null;
  const day = Number(match[1]);
  return day >= 1 && day <= 31 ? day : null;
}

const MONTHS = [
  "janeiro",
  "fevereiro",
  "marco",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

function requestedMonth(folded: string): number | null {
  const index = MONTHS.findIndex((month) => new RegExp(`\\b${month}\\b`).test(folded));
  return index < 0 ? null : index + 1;
}

function amountFromText(text: string): number | null {
  const amount = extractFinancialAmount(text);
  return amount == null ? null : Math.round(amount * 100) / 100;
}

function isRemainingRequest(folded: string): boolean {
  return /\b(?:restante|resto|quitei\s+a|paguei\s+a\s+fatura|paguei\s+o\s+cart[aã]o)\b/.test(
    folded,
  );
}

function metadataKey(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const value = (metadata as Record<string, unknown>)["settlementIdempotencyKey"];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function originalPaymentRequest(messages: ConversationMessage[]): PendingSettlement | null {
  const current = messages[messages.length - 1];
  if (
    !current ||
    current.role !== "user" ||
    (!isConfirmation(current.text) && !isPendingCancellation(current.text))
  )
    return null;
  const assistant = messages
    .slice(0, -1)
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(
      ({ message }) =>
        message.role === "assistant" &&
        /registrar (?:o pagamento|pagamento)|confirma.*pagamento da fatura/i.test(message.text),
    );
  if (!assistant || wasPendingActionSuperseded(messages, assistant.index, messages.length - 1))
    return null;
  const source = messages
    .slice(0, assistant.index)
    .reverse()
    .find((message) => message.role === "user")?.text;
  if (!source) return null;
  return {
    source,
    idempotencyKey: metadataKey(assistant.message.metadata) ?? crypto.randomUUID(),
    ...(settlementContextMetadata(assistant.message.metadata) ?? {}),
  };
}

function recentSettlementContext(messages: ConversationMessage[]): RecentSettlementContext | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    if (message.role === "assistant") {
      const metadata = settlementContextMetadata(message.metadata);
      if (metadata && /registrado|est[aá]\s+paga/i.test(message.text)) {
        return { source: "fatura", ...metadata };
      }
      continue;
    }
    const folded = fold(message.text);
    if (isConfirmation(message.text)) continue;
    if (isPendingCancellation(message.text)) return null;
    if (isPaymentQuery(folded) && !hasCardInvoiceReference(folded)) continue;
    if (isShortPaymentFollowUp(message.text) && !hasCardInvoiceReference(folded)) continue;
    if (hasInvoiceObligationReference(folded) && hasCompletedPaymentVerb(folded)) {
      return { source: message.text };
    }
    return null;
  }
  return null;
}

async function invoiceCandidates(
  supabase: AuthedClient,
  userId: string,
  card: CreditCard,
  text: string,
): Promise<Candidate[]> {
  const folded = fold(text);
  const data = await readOrderedPages((start, end) =>
    supabase
      .from("transactions")
      .select("billing_due_date", { count: "exact" })
      .eq("user_id", userId)
      .eq("card_id", card.id)
      .eq("kind", "expense")
      .eq("payment_method", "credit_card")
      .not("billing_due_date", "is", null)
      .order("id")
      .range(start, end),
  );
  const dates = [
    ...new Set((data ?? []).map((row) => row.billing_due_date).filter(Boolean)),
  ] as string[];
  const month = requestedMonth(folded);
  const day = requestedDay(folded);
  const candidates = await Promise.all(
    dates.map(async (dueDate) => {
      if (month && Number(dueDate.slice(5, 7)) !== month) return null;
      if (day && Number(dueDate.slice(8, 10)) !== day) return null;
      const projected = await projectedInvoiceForDueDate(supabase, userId, card, dueDate);
      if (projected.amount <= 0) return null;
      const settlements = await readOrderedPages((start, end) =>
        supabase
          .from("card_settlements")
          .select("amount", { count: "exact" })
          .eq("user_id", userId)
          .eq("card_id", card.id)
          .eq("billing_due_date", dueDate)
          .order("id")
          .range(start, end),
      );
      const paid =
        settlements.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100;
      return {
        card,
        dueDate,
        summary: deriveCardInvoicePaymentSummary(projected.amount, paid),
        transactionCount: projected.transactionCount,
      } satisfies Candidate;
    }),
  );
  return candidates.filter((candidate): candidate is Candidate => candidate !== null);
}

async function resolveCandidates(
  supabase: AuthedClient,
  userId: string,
  text: string,
  recentTarget?: RecentSettlementContext | null,
): Promise<{ cards: CreditCard[]; candidates: Candidate[] }> {
  const cards = await listCreditCards(supabase, { includeInactive: true });
  if (recentTarget?.cardId && recentTarget.billingDueDate) {
    const card = cards.find((item) => item.id === recentTarget.cardId);
    if (card) {
      const candidates = await invoiceCandidates(supabase, userId, card, text);
      return {
        cards: [card],
        candidates: candidates.filter(
          (candidate) => candidate.dueDate === recentTarget.billingDueDate,
        ),
      };
    }
  }
  const referenced = findCardsByReference(text, cards);
  const selected = referenced.length ? referenced : cards;
  const candidates = (
    await Promise.all(selected.map((card) => invoiceCandidates(supabase, userId, card, text)))
  ).flat();
  return { cards: selected, candidates };
}

function statusCopy(summary: Candidate["summary"]): string {
  if (summary.status === "UNPAID") return "ainda não foi paga";
  if (summary.status === "PARTIALLY_PAID") {
    return `parcialmente paga: você já pagou ${money(summary.paid)} e faltam ${money(summary.remaining)}`;
  }
  if (summary.status === "PAID") return "está paga";
  if (summary.status === "ADJUSTMENT_REQUIRED") {
    return `precisa de ajuste: há ${money(summary.overpaid)} pagos acima do valor atual projetado`;
  }
  return "não tem valores registrados";
}

function queryIntent(sourceFolded: string): SettlementIntent {
  if (/\bquanto\s+(?:ainda\s+)?falta|quanto\s+(?:ainda\s+)?fica/.test(sourceFolded))
    return "query_card_invoice_remaining";
  if (/\b(?:est[aá]\s+paga|pagamento\s+registrado)\b/.test(sourceFolded))
    return "query_card_invoice_status";
  if (/\bquanto\s+(?:j[aá]\s+)?paguei\b/.test(sourceFolded))
    return "query_card_invoice_payment_amount";
  return "query_card_invoice_payment";
}

export async function routeSettlementIntent({
  text,
  supabase,
  userId,
  conversation = [],
}: {
  text: string;
  supabase: AuthedClient;
  userId: string;
  conversation?: ConversationMessage[];
}): Promise<SettlementIntentResult | null> {
  const folded = fold(text);
  const pending = originalPaymentRequest([...conversation, { role: "user", text }]);
  const recent = recentSettlementContext(conversation);
  const shortFollowUp = isShortPaymentFollowUp(text) && !hasCardInvoiceReference(folded);
  const canUseRecent =
    (!pending || shortFollowUp) &&
    !hasCardInvoiceReference(folded) &&
    Boolean(recent) &&
    (isPaymentQuery(folded) || hasCompletedPaymentVerb(folded));
  const source =
    pending && !shortFollowUp
      ? pending.source
      : canUseRecent
        ? `${text} ${recent?.source ?? "fatura"}`
        : text;
  const sourceFolded = fold(source);
  const query =
    (hasCardInvoiceReference(folded) || canUseRecent) &&
    (isPaymentQuery(folded) || isAggregateCardPayableQuery(text));
  const write =
    hasInvoiceObligationReference(sourceFolded) &&
    hasCompletedPaymentVerb(sourceFolded) &&
    !query &&
    !isAggregateCardPayableQuery(source);

  if (!pending && isPendingCancellation(text)) {
    return result("settle_card_invoice", "cancelled", "Tudo bem, não registrei o pagamento.");
  }
  if (!pending && !write && !query) return null;
  if (pending && isPendingCancellation(text)) {
    return result("settle_card_invoice", "cancelled", "Tudo bem, não registrei o pagamento.");
  }

  if (
    isAggregateCardPayableQuery(source) &&
    !requestedMonth(sourceFolded) &&
    !requestedDay(sourceFolded)
  ) {
    const invoices = await getPayableInvoices(supabase, userId);
    const referenced = findCardsByReference(
      source,
      await listCreditCards(supabase, { includeInactive: true }),
    );
    const selected = referenced.length
      ? invoices.filter((i) => referenced.some((c) => c.id === i.cardId))
      : invoices;
    const total = payableInvoiceSummary(selected).payableTotal;
    return result(
      "query_card_invoice_payment",
      "query",
      total > 0
        ? `Você tem ${money(total)} de saldo restante para pagar no cartão.`
        : "Você não tem saldo de faturas para pagar nos cartões.",
    );
  }
  const resolved = await resolveCandidates(
    supabase,
    userId,
    source,
    pending?.cardId && pending.billingDueDate ? pending : canUseRecent ? recent : null,
  );
  const explicitCard = findCardsByReference(source, resolved.cards);
  if (
    resolved.cards.length > 1 &&
    explicitCard.length === 0 &&
    !isAggregateCardPayableQuery(source)
  ) {
    return result(
      query ? "query_card_invoice_payment" : "settle_card_invoice",
      "clarification",
      `Qual cartão você quer usar? ${resolved.cards.map((card) => card.name).join(", ")}.`,
    );
  }

  if (isAggregateCardPayableQuery(source)) {
    const total = resolved.candidates.reduce((sum, item) => sum + item.summary.remaining, 0);
    return result(
      "query_card_invoice_payment",
      "query",
      total > 0
        ? `Você tem ${money(total)} de saldo restante para pagar no cartão.`
        : "Você não tem saldo de faturas para pagar nos cartões.",
    );
  }

  if (resolved.candidates.length === 0) {
    return result(
      query ? queryIntent(sourceFolded) : "settle_card_invoice",
      "query",
      "Não encontrei fatura para esse cartão e período.",
    );
  }
  if (resolved.candidates.length > 1) {
    return result(
      query ? queryIntent(sourceFolded) : "settle_card_invoice",
      "clarification",
      `Encontrei mais de uma fatura compatível: ${resolved.candidates.map((candidate) => `${dateLabel(candidate.dueDate)} (${money(candidate.summary.gross)})`).join("; ")}. Qual vencimento você quer usar?`,
    );
  }

  const candidate = resolved.candidates[0]!;
  if (query) {
    const intent = queryIntent(sourceFolded);
    const response =
      intent === "query_card_invoice_remaining"
        ? `Faltam ${money(candidate.summary.remaining)} na fatura do ${candidate.card.name}.`
        : intent === "query_card_invoice_status"
          ? `A fatura do ${candidate.card.name} está ${statusCopy(candidate.summary)}.`
          : intent === "query_card_invoice_payment_amount"
            ? `Você já pagou ${money(candidate.summary.paid)} da fatura do ${candidate.card.name}.`
            : `A fatura do ${candidate.card.name} está em ${money(candidate.summary.gross)}. Você já pagou ${money(candidate.summary.paid)} e faltam ${money(candidate.summary.remaining)}.`;
    return result(intent, "query", response);
  }

  if (candidate.summary.status === "ADJUSTMENT_REQUIRED") {
    return result(
      "settle_card_invoice",
      "query",
      `Essa fatura precisa de ajuste: há ${money(candidate.summary.overpaid)} pagos acima do valor atual projetado. Não registrei outro pagamento.`,
    );
  }
  if (candidate.summary.remaining <= 0) {
    return result(
      "settle_card_invoice",
      "query",
      `Essa fatura do ${candidate.card.name} já está paga.`,
    );
  }

  const amount = amountFromText(text) ?? amountFromText(source);
  const mode: CardInvoicePaymentMode =
    amount != null && !isRemainingRequest(sourceFolded) ? "SPECIFIC_AMOUNT" : "REMAINING";
  if (mode === "SPECIFIC_AMOUNT" && amount! > candidate.summary.remaining) {
    return result(
      "settle_card_invoice",
      "query",
      `O saldo restante dessa fatura é ${money(candidate.summary.remaining)}. Não registrei nenhum pagamento.`,
    );
  }
  const featureEnabled = process.env["PARTIAL_SETTLEMENT_SCHEMA_ENABLED"] === "true";
  if (!featureEnabled) {
    return result(
      "settle_card_invoice",
      "query",
      "O pagamento de fatura ainda não está disponível nesta conta. Não registrei nenhum pagamento.",
    );
  }

  const key = pending?.idempotencyKey ?? crypto.randomUUID();
  const confirmation =
    mode === "REMAINING"
      ? `Registrar o pagamento do saldo restante de ${money(candidate.summary.remaining)} da fatura do ${candidate.card.name}, com vencimento em ${dateLabel(candidate.dueDate)}?`
      : `Registrar pagamento de ${money(amount!)} da fatura do ${candidate.card.name}, com vencimento em ${dateLabel(candidate.dueDate)}?`;
  if (!pending) {
    return result("settle_card_invoice", "confirmation", confirmation, {
      mode,
      requestedAmount: mode === "SPECIFIC_AMOUNT" ? amount : null,
      cardId: candidate.card.id,
      billingDueDate: candidate.dueDate,
      idempotencyKey: key,
    });
  }

  let payment: Awaited<ReturnType<typeof recordCardInvoicePayment>>;
  try {
    payment = await recordCardInvoicePayment(
      supabase,
      mode === "SPECIFIC_AMOUNT"
        ? {
            cardId: candidate.card.id,
            billingDueDate: candidate.dueDate,
            mode,
            requestedAmount: amount!,
            idempotencyKey: key,
          }
        : {
            cardId: candidate.card.id,
            billingDueDate: candidate.dueDate,
            mode,
            idempotencyKey: key,
          },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/excede o saldo|saldo restante/i.test(message)) {
      return result(
        "settle_card_invoice",
        "query",
        "O saldo dessa fatura mudou antes da confirmação. Atualizei a consulta e não registrei esse pagamento.",
      );
    }
    if (/não há saldo|já está paga/i.test(message)) {
      return result(
        "settle_card_invoice",
        "query",
        "Essa fatura já está paga ou não tem saldo restante.",
      );
    }
    if (/ajuste|excedem o total/i.test(message)) {
      return result(
        "settle_card_invoice",
        "query",
        "Essa fatura precisa de ajuste. Não registrei outro pagamento.",
      );
    }
    if (/idempotência/i.test(message)) {
      return result(
        "settle_card_invoice",
        "query",
        "Não consegui confirmar esse pagamento com segurança. Nenhum dado foi alterado.",
      );
    }
    throw error;
  }
  const success =
    payment.remaining > 0
      ? `Pagamento de ${money(payment.acceptedAmount)} registrado. Ainda faltam ${money(payment.remaining)} nessa fatura.`
      : `Pagamento registrado. A fatura do ${candidate.card.name} está paga.`;
  return result("settle_card_invoice", "write", success, {
    idempotencyKey: key,
    cardId: candidate.card.id,
    billingDueDate: candidate.dueDate,
  });
}
