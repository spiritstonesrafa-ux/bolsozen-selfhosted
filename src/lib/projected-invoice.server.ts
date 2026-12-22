import { readOrderedPages } from "./read-pages.server";
import type { AuthedClient } from "@/lib/finance.server";
import {
  getLocalDateString,
  localMonthRange,
  shiftCivilDate,
  shiftCivilDateByMonths,
} from "@/lib/local-date";
import { listCreditCards, type CreditCard } from "@/lib/credit-cards.server";

export type ProjectedInvoiceTransaction = {
  amount: number | string;
  card_id: string | null;
  billing_due_date: string | null;
};

export type ProjectedInvoice = {
  card: CreditCard;
  targetDueDate: string | null;
  amount: number;
  transactionCount: number;
  configured: boolean;
};

export type CardDuePeriod = {
  card: CreditCard;
  dueDate: string;
};

export function nextCardDate(today: string, day: number): string {
  const current = shiftCivilDateByMonths(`${today.slice(0, 8)}01`, 0, day);
  return current >= today ? current : shiftCivilDateByMonths(current, 1, day);
}

export function cardDueDateForMonth(year: number, month: number, day: number): string {
  return shiftCivilDateByMonths(
    `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`,
    0,
    day,
  );
}

export function formatCivilDate(value: string): string {
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

export function aggregateProjectedInvoice(
  rows: ProjectedInvoiceTransaction[],
  cardId: string,
  targetDueDate: string,
): { amount: number; transactionCount: number } {
  const matching = rows.filter(
    (row) => row.card_id === cardId && row.billing_due_date === targetDueDate,
  );
  return {
    amount: matching.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100,
    transactionCount: matching.length,
  };
}

async function loadInvoiceTransactions(
  supabase: AuthedClient,
  userId: string,
  options: { cardId?: string; dueDate?: string; month?: { start: string; end: string } },
): Promise<ProjectedInvoiceTransaction[]> {
  return readOrderedPages((start, end) => {
    let query = supabase
      .from("transactions")
      .select("amount, card_id, billing_due_date", { count: "exact" })
      .eq("user_id", userId)
      .eq("kind", "expense")
      .eq("payment_method", "credit_card")
      .not("card_id", "is", null)
      .not("billing_due_date", "is", null);
    if (options.cardId) query = query.eq("card_id", options.cardId);
    if (options.dueDate) query = query.eq("billing_due_date", options.dueDate);
    if (options.month) {
      query = query
        .gte("billing_due_date", options.month.start)
        .lte("billing_due_date", options.month.end);
    }
    return query.order("id").range(start, end);
  });
}

export function findCardsByReference(text: string, cards: CreditCard[]): CreditCard[] {
  const normalized = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return cards.filter((card) => {
    const name = card.name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
    return name.length > 0 && normalized.includes(name);
  });
}

export function findCardsByDueDay(cards: CreditCard[], dueDay: number): CreditCard[] {
  return cards.filter((card) => card.dueDay === dueDay);
}

export async function projectedInvoiceForCard(
  supabase: AuthedClient,
  userId: string,
  card: CreditCard,
  today = getLocalDateString(),
): Promise<ProjectedInvoice> {
  if (card.dueDay == null) {
    return { card, targetDueDate: null, amount: 0, transactionCount: 0, configured: false };
  }
  const targetDueDate = nextCardDate(today, card.dueDay);
  return projectedInvoiceForDueDate(supabase, userId, card, targetDueDate);
}

/** Selects the next future persisted invoice with a non-zero gross amount. */
export async function projectedInvoiceForNextRelevantDate(
  supabase: AuthedClient,
  userId: string,
  card: CreditCard,
  today = getLocalDateString(),
): Promise<ProjectedInvoice> {
  if (card.dueDay == null) {
    return { card, targetDueDate: null, amount: 0, transactionCount: 0, configured: false };
  }
  const rows = await loadInvoiceTransactions(supabase, userId, { cardId: card.id });
  const dates = [...new Set(rows.map((row) => row.billing_due_date).filter(Boolean))]
    .filter((date): date is string => date !== null && date >= today)
    .sort();
  for (const dueDate of dates) {
    const aggregate = aggregateProjectedInvoice(rows, card.id, dueDate);
    if (aggregate.amount > 0) {
      return { card, targetDueDate: dueDate, ...aggregate, configured: true };
    }
  }
  const nominalDueDate = nextCardDate(today, card.dueDay);
  return {
    card,
    targetDueDate: nominalDueDate,
    ...aggregateProjectedInvoice(rows, card.id, nominalDueDate),
    configured: true,
  };
}

/**
 * Aggregates a specific persisted billing due date. This is intentionally
 * separate from the "next invoice" query because a settlement may target a
 * past or future due date explicitly.
 */
export async function projectedInvoiceForDueDate(
  supabase: AuthedClient,
  userId: string,
  card: CreditCard,
  dueDate: string,
): Promise<ProjectedInvoice> {
  const rows = await loadInvoiceTransactions(supabase, userId, {
    cardId: card.id,
    dueDate,
  });
  const aggregate = aggregateProjectedInvoice(rows, card.id, dueDate);
  return { card, targetDueDate: dueDate, ...aggregate, configured: card.dueDay != null };
}

export async function projectedCardTotalForCurrentMonth(
  supabase: AuthedClient,
  userId: string,
  today = getLocalDateString(),
): Promise<{
  amount: number;
  transactionCount: number;
  byCard: Array<{ card: CreditCard; amount: number }>;
}> {
  const cards = await listCreditCards(supabase, { includeInactive: true });
  const rows = await loadInvoiceTransactions(supabase, userId, {
    month: localMonthRange(new Date(`${today}T12:00:00Z`)),
  });
  const byCard = cards
    .map((card) => ({
      card,
      amount:
        rows
          .filter((row) => row.card_id === card.id)
          .reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0) / 100,
    }))
    .filter((item) => item.amount > 0);
  return {
    amount: byCard.reduce((sum, item) => sum + Math.round(item.amount * 100), 0) / 100,
    transactionCount: rows.length,
    byCard,
  };
}

export function cardsDueInNextDays(
  cards: CreditCard[],
  today = getLocalDateString(),
  days = 7,
): CardDuePeriod[] {
  const end = shiftCivilDate(today, days);
  return cards
    .filter((card) => card.dueDay != null)
    .map((card) => ({ card, dueDate: nextCardDate(today, card.dueDay!) }))
    .filter((item) => item.dueDate >= today && item.dueDate <= end)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}
