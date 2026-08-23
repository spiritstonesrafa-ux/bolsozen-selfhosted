import type { CreditCard } from "@/lib/credit-cards.server";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/payment-methods";

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function key(value: string): string {
  return fold(value).trim().replace(/\s+/g, " ");
}

export type PaymentResolution = {
  paymentMethod: PaymentMethod | null;
  cardId: string | null;
  cardName: string | null;
  needsCardChoice: boolean;
  unknownCardName: string | null;
  dueDayNoMatch?: number | null;
  dueDayConflict?: {
    cardName: string;
    actualDueDay: number | null;
    requestedDueDay: number;
  } | null;
};

export function needsPaymentMethodClarification(
  text: string,
  resolution: PaymentResolution,
): boolean {
  void text;
  return (
    resolution.paymentMethod === null &&
    resolution.cardId === null &&
    resolution.unknownCardName === null &&
    !resolution.needsCardChoice
  );
}

/** Resolves only exact registered card names; it intentionally avoids fuzzy matches. */
export function resolvePaymentFromText(text: string, cards: CreditCard[]): PaymentResolution {
  const normalized = key(text);
  const activeCards = cards.filter((card) => card.active);
  const hasCreditWord = /\b(?:credito|cartao|cartao de credito)\b/.test(normalized);
  const dueDayMatch = /\bvence\b\s*(?:dia\s*)?(\d{1,2})\b/.exec(normalized);
  let paymentMethod: PaymentMethod | null = null;
  if (/\b(?:pix)\b/.test(normalized)) paymentMethod = "pix";
  else if (/\b(?:dinheiro|especie)\b/.test(normalized)) paymentMethod = "cash";
  else if (/\b(?:debito|cartao de debito)\b/.test(normalized)) paymentMethod = "debit_card";
  else if (hasCreditWord) paymentMethod = "credit_card";

  const matched = activeCards.filter((card) => {
    const cardName = key(card.name);
    return (
      cardName.length > 0 &&
      new RegExp(`(?:^|\\s)${escapeRegExp(key(cardName))}(?:$|\\s|[,.!?])`).test(normalized)
    );
  });
  const hasCardDueContext = hasCreditWord || matched.length > 0;
  const requestedDueDay = hasCardDueContext && dueDayMatch ? Number(dueDayMatch[1]) : null;
  const explicitCard = normalized.match(
    /\b(?:cartao(?:\s+de\s+credito)?|credito|paguei\s+com|usei)\s+(?:do\s+|da\s+|de\s+)?([a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*)?)/,
  );
  const candidate = explicitCard?.[1];
  const unknownCardName =
    matched.length === 0 && candidate && (paymentMethod === null || paymentMethod === "credit_card")
      ? candidate
      : null;
  if (requestedDueDay !== null && (requestedDueDay < 1 || requestedDueDay > 31)) {
    return {
      paymentMethod: "credit_card",
      cardId: null,
      cardName: null,
      needsCardChoice: false,
      unknownCardName: null,
      dueDayNoMatch: requestedDueDay,
      dueDayConflict: null,
    };
  }
  if (requestedDueDay !== null && matched.length === 1) {
    const card = matched[0]!;
    if (card.dueDay !== requestedDueDay) {
      return {
        paymentMethod: "credit_card",
        cardId: null,
        cardName: null,
        needsCardChoice: false,
        unknownCardName: null,
        dueDayNoMatch: null,
        dueDayConflict: {
          cardName: card.name,
          actualDueDay: card.dueDay,
          requestedDueDay,
        },
      };
    }
  }
  if (requestedDueDay !== null && matched.length === 0) {
    const dueCards = activeCards.filter((card) => card.dueDay === requestedDueDay);
    if (dueCards.length === 1) {
      return {
        paymentMethod: "credit_card",
        cardId: dueCards[0]!.id,
        cardName: dueCards[0]!.name,
        needsCardChoice: false,
        unknownCardName: null,
        dueDayNoMatch: null,
        dueDayConflict: null,
      };
    }
    if (dueCards.length > 1) {
      return {
        paymentMethod: "credit_card",
        cardId: null,
        cardName: null,
        needsCardChoice: true,
        unknownCardName: null,
        dueDayNoMatch: null,
        dueDayConflict: null,
      };
    }
    return {
      paymentMethod: "credit_card",
      cardId: null,
      cardName: null,
      needsCardChoice: false,
      unknownCardName: null,
      dueDayNoMatch: requestedDueDay,
      dueDayConflict: null,
    };
  }
  if (unknownCardName) {
    return {
      paymentMethod,
      cardId: null,
      cardName: null,
      needsCardChoice: false,
      unknownCardName,
      dueDayNoMatch: null,
      dueDayConflict: null,
    };
  }
  if (matched.length === 1) {
    return {
      paymentMethod: "credit_card",
      cardId: matched[0]!.id,
      cardName: matched[0]!.name,
      needsCardChoice: false,
      unknownCardName,
      dueDayNoMatch: null,
      dueDayConflict: null,
    };
  }
  if (matched.length > 1) {
    return {
      paymentMethod: "credit_card",
      cardId: null,
      cardName: null,
      needsCardChoice: true,
      unknownCardName,
      dueDayNoMatch: null,
      dueDayConflict: null,
    };
  }
  if (paymentMethod === "credit_card" && activeCards.length === 1) {
    return {
      paymentMethod,
      cardId: activeCards[0]!.id,
      cardName: activeCards[0]!.name,
      needsCardChoice: false,
      unknownCardName: null,
      dueDayNoMatch: null,
      dueDayConflict: null,
    };
  }
  if (paymentMethod === "credit_card" && activeCards.length > 1) {
    return {
      paymentMethod,
      cardId: null,
      cardName: null,
      needsCardChoice: true,
      unknownCardName: null,
      dueDayNoMatch: null,
      dueDayConflict: null,
    };
  }
  // A named card can follow the generic token: "cartão Santander", "crédito do Santander"
  // or "paguei com Santander". Keep this exact (not fuzzy) so a bank mentioned elsewhere
  // is never silently selected.
  return {
    paymentMethod,
    cardId: null,
    cardName: null,
    needsCardChoice: false,
    unknownCardName,
    dueDayNoMatch: null,
    dueDayConflict: null,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function paymentMethodValues(): readonly PaymentMethod[] {
  return PAYMENT_METHODS;
}
