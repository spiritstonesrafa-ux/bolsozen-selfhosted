import type { AuthedClient } from "@/lib/finance.server";
import {
  cardsDueInNextDays,
  cardDueDateForMonth,
  findCardsByDueDay,
  findCardsByReference,
  formatCivilDate,
  nextCardDate,
  projectedCardTotalForCurrentMonth,
  projectedInvoiceForDueDate,
  projectedInvoiceForNextRelevantDate,
} from "@/lib/projected-invoice.server";
import { getLocalDateString } from "@/lib/local-date";
import { listCreditCards, type CreditCard } from "@/lib/credit-cards.server";

export type InvoiceIntent =
  | "query_card_closing"
  | "query_card_due"
  | "query_projected_invoice"
  | "query_projected_card_total"
  | "query_cards_due_period";

export type InvoiceIntentResult = {
  handled: true;
  intent: InvoiceIntent;
  action: "query" | "clarification";
  response: string;
  data: Record<string, never>;
  skipLLM: true;
};

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function result(
  intent: InvoiceIntent,
  response: string,
  action: "query" | "clarification" = "query",
): InvoiceIntentResult {
  return { handled: true, intent, action, response, data: {}, skipLLM: true };
}

function dueDayReference(text: string): number | null {
  const match = fold(text).match(/\b(?:vence|vencimento)\s*(?:no|dia)?\s*(\d{1,2})\b/);
  if (!match) return null;
  const day = Number(match[1]);
  return day >= 1 && day <= 31 ? day : null;
}

const INVOICE_MONTHS = [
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

function invoiceMonthReference(folded: string): number | null {
  const index = INVOICE_MONTHS.findIndex((month) => new RegExp(`\\b${month}\\b`).test(folded));
  return index < 0 ? null : index + 1;
}

function invoiceYearReference(folded: string): number | null {
  const match = folded.match(/\b(20\d{2})\b/);
  return match ? Number(match[1]) : null;
}

function cardReference(text: string, cards: CreditCard[]): CreditCard[] {
  const byName = findCardsByReference(text, cards);
  if (byName.length) return byName;
  const dueDay = dueDayReference(text);
  return dueDay == null ? [] : findCardsByDueDay(cards, dueDay);
}

function cardClarification(cards: CreditCard[]): InvoiceIntentResult {
  return result(
    "query_projected_invoice",
    `Encontrei mais de um cartão compatível: ${cards.map((card) => card.name).join(", ")}. Qual deles você quer consultar?`,
    "clarification",
  );
}

export function isAggregateCardPayableQuery(text: string): boolean {
  const folded = fold(text);
  return (
    /\b(?:quanto|total)\b.*\b(?:cartao|cartoes)\b.*\b(?:pagar|mes|fatura)\b/.test(folded) ||
    /\bquanto\b.*\b(?:tenho|vou pagar)\b.*\b(?:nos?|de)\s+cart(?:ao|oes)\b/.test(folded) ||
    /\bquanto\b.*\b(?:estao|minhas)\b.*\bfaturas\b/.test(folded)
  );
}

function looksLikeCardQuery(folded: string, text: string, cards: CreditCard[]): boolean {
  if (
    /\b(?:comprei|gastei|lancei|lancar|registrar|registre|adicionar|adicione|paguei)\b/.test(
      folded,
    ) ||
    /\b(?:a\s+)?compra\b.*\bfoi\b/.test(folded)
  ) {
    return false;
  }
  if (/\b(cartao|cartoes|fatura|fecha|fechamento|pagar)\b/.test(folded)) return true;
  return /\b(vence|vencimento)\b/.test(folded) && findCardsByReference(text, cards).length > 0;
}

export async function routeInvoiceIntent({
  text,
  supabase,
  userId,
}: {
  text: string;
  supabase: AuthedClient;
  userId: string;
}): Promise<InvoiceIntentResult | null> {
  const folded = fold(text);
  const cards = await listCreditCards(supabase, { includeInactive: true });
  if (!looksLikeCardQuery(folded, text, cards)) return null;
  const totalQuery = isAggregateCardPayableQuery(text);
  if (totalQuery) {
    const total = await projectedCardTotalForCurrentMonth(supabase, userId);
    if (!total.transactionCount) {
      return result(
        "query_projected_card_total",
        "Com base nas compras já registradas no BolsoZen, não há valores de cartão com vencimento neste mês.",
      );
    }
    const details = total.byCard
      .map((item) => `${item.card.name}: ${money(item.amount)}`)
      .join("; ");
    return result(
      "query_projected_card_total",
      `Com base nas compras já registradas no BolsoZen, você tem ${money(total.amount)} para pagar neste mês${details ? ` (${details})` : ""}.`,
    );
  }

  if (/\b(quais|cartoes|cartões)\b.*\b(vencem|vence)\b.*\b(semana|dias?)\b/.test(folded)) {
    const due = cardsDueInNextDays(cards);
    return result(
      "query_cards_due_period",
      due.length
        ? `Nos próximos 7 dias vencem: ${due.map((item) => `${item.card.name} em ${formatCivilDate(item.dueDate)}`).join("; ")}.`
        : "Não há cartões vencendo nos próximos 7 dias.",
    );
  }

  const references = cardReference(text, cards);
  if (references.length > 1) return cardClarification(references);
  if (!references.length) return null;
  const card = references[0]!;
  const invoiceQuery = /\b(fatura|vai vir|tenho .* pagar|quanto .* cartao|quanto .* cartão)\b/.test(
    folded,
  );
  const closingQuery = /\b(fecha|fechamento)\b/.test(folded);
  const dueQuery = /\b(vence|vencimento)\b/.test(folded);

  if (invoiceQuery) {
    if (card.dueDay == null) {
      return result(
        "query_projected_invoice",
        `O vencimento do ${card.name} não está configurado. Não consigo calcular uma fatura projetada sem essa informação.`,
      );
    }
    const explicitMonth = invoiceMonthReference(folded);
    const projected = explicitMonth
      ? await projectedInvoiceForDueDate(
          supabase,
          userId,
          card,
          cardDueDateForMonth(
            invoiceYearReference(folded) ?? Number(getLocalDateString().slice(0, 4)),
            explicitMonth,
            card.dueDay,
          ),
        )
      : await projectedInvoiceForNextRelevantDate(supabase, userId, card);
    if (!projected.targetDueDate) {
      return result(
        "query_projected_invoice",
        `O vencimento do ${card.name} não está configurado. Não consigo calcular uma fatura projetada sem essa informação.`,
      );
    }
    return result(
      "query_projected_invoice",
      projected.transactionCount
        ? `Com base nas compras já registradas no BolsoZen, a fatura projetada do ${card.name} que vence em ${formatCivilDate(projected.targetDueDate)} soma ${money(projected.amount)}.`
        : `Até agora, não há compras registradas pelo BolsoZen na fatura do ${card.name} que vence em ${formatCivilDate(projected.targetDueDate)}.`,
    );
  }

  if (closingQuery) {
    if (card.closingDay == null) {
      return result("query_card_closing", `O fechamento do ${card.name} não está configurado.`);
    }
    const today = getLocalDateString();
    const closingDate = nextCardDate(today, card.closingDay);
    return result(
      "query_card_closing",
      `O ${card.name} fecha dia ${card.closingDay}. ${closingDate === today ? "Fecha hoje." : `O próximo fechamento é em ${formatCivilDate(closingDate)}.`}`,
    );
  }

  if (dueQuery) {
    if (card.dueDay == null) {
      return result("query_card_due", `O vencimento do ${card.name} não está configurado.`);
    }
    const today = getLocalDateString();
    const dueDate = nextCardDate(today, card.dueDay);
    return result(
      "query_card_due",
      `O ${card.name} vence dia ${card.dueDay}. ${dueDate === today ? "Vence hoje." : `O próximo vencimento é em ${formatCivilDate(dueDate)}.`}`,
    );
  }
  return null;
}
