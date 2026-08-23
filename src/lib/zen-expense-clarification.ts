export type ExpenseClarificationMessage = {
  role: "user" | "assistant";
  text: string;
};

export type PendingExpenseClarification =
  { kind: "pending"; originalText: string; combinedText: string } | { kind: "cancelled" } | null;

import { isPendingCancellation, wasPendingActionSuperseded } from "@/lib/pending-action-safety";

const VALUE_FOLLOW_UP =
  /^(?:(?:foi|era|ficou|saiu|deu)\s+)?(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(?:reais?|rs?))?[.!?]?$/i;
const INSTALLMENT_VALUE_FOLLOW_UP =
  /^(?:(?:(?:foi|era|ficou|saiu|deu)\s+)?(?:r\$\s*)?\d[\d.,]*\s+(?:parcelad[oa]?\s+em\s+\d{1,3}(?:\s*(?:x|vezes|parcelas?))?|em\s+\d{1,3}\s*(?:x|vezes|parcelas?)|em\s+\d{1,3}\s+de\s+(?:r\$\s*)?\d[\d.,]*)|(?:vou\s+pagar\s+em|dividi\s+em|ficou\s+em)\s+\d{1,3}\s+de\s+(?:r\$\s*)?\d[\d.,]*)[.!?]?$/i;
const FINANCIAL_ORIGINAL = /\b(?:gastei|paguei|comprei|abastec\w*|coloquei|despesa|compra)\b/i;
const CLARIFICATION_RESPONSE = /qual (?:foi )?o valor|informe o valor|qual o valor do gasto/i;
const PAYMENT_CLARIFICATION_RESPONSE =
  /como voc[eê] pagou|pode ser pix, dinheiro, d[eé]bito ou algum cart[aã]o/i;
const PAYMENT_FOLLOW_UP =
  /^(?:(?:foi|usei|paguei)\s+(?:no|na|em|com|o|a)?\s*)?(?:pix|dinheiro|esp(?:e|é)cie|d(?:e|é)bito|cr(?:e|é)dito|cart(?:a|ã)o|[\p{L}][\p{L}\s-]{1,59})[.!?]?$/iu;
const COMBINED_VALUE_PAYMENT_FOLLOW_UP =
  /^(?:(?:foi|era|ficou|saiu|deu)\s+)?(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(?:reais?|rs?))?\s+(?:no|na|em|com|o|a)\s+(?:pix|dinheiro|esp(?:e|é)cie|d(?:e|é)bito|cr(?:e|é)dito|cart(?:a|ã)o(?:\s+[\p{L}][\p{L}\s-]{1,59})?|[\p{L}][\p{L}\s-]{1,59})[.!?]?$/iu;
const INCOMPLETE_INSTALLMENT_MARKER =
  /\b(?:parcelad[oa]?\s+em\s+\d{1,3}(?:\s*(?:x|vezes|parcelas?))?|(?:em\s+)?\d{1,3}\s*(?:x|vezes|parcelas?)|\d{1,3}\s+parcelas?)\b/iu;
const TRAILING_CARD_REFERENCE =
  /\s+((?:no|na|em|com)\s+(?:o\s+|a\s+)?(?:cart[aã]o\s+)?[\p{L}\d][\p{L}\d -]{0,59})$/iu;

function combineExpenseClarification(original: string, current: string): string {
  const answer = current.replace(/^(?:foi|era|ficou|saiu|deu)\s+/i, "").trim();
  if (!VALUE_FOLLOW_UP.test(current)) return `${original} ${answer}`;

  const installment = INCOMPLETE_INSTALLMENT_MARKER.exec(original);
  if (!installment || installment.index === undefined) return `${original} ${answer}`;

  let before = original.slice(0, installment.index).trim();
  const after = original.slice(installment.index + installment[0].length).trim();
  const cardBefore = before.match(TRAILING_CARD_REFERENCE);
  const movedCard = cardBefore?.[1]?.trim();
  if (cardBefore?.index !== undefined) before = before.slice(0, cardBefore.index).trim();

  return [before, `por ${answer}`, installment[0], after, movedCard].filter(Boolean).join(" ");
}

export function findPendingExpenseClarification(
  messages: ExpenseClarificationMessage[],
  currentText: string,
): PendingExpenseClarification {
  const current = currentText.trim();
  const currentIndex = messages.length - 1;
  const clarificationIndex = messages
    .slice(0, currentIndex)
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(
      ({ message }) =>
        message.role === "assistant" &&
        (CLARIFICATION_RESPONSE.test(message.text) ||
          PAYMENT_CLARIFICATION_RESPONSE.test(message.text)),
    )?.index;
  if (clarificationIndex === undefined) return null;
  if (isPendingCancellation(current)) return { kind: "cancelled" };
  const clarificationWasAlreadyAnswered = messages
    .slice(clarificationIndex + 1, currentIndex)
    .some(
      (message) =>
        message.role === "user" &&
        (VALUE_FOLLOW_UP.test(message.text) ||
          INSTALLMENT_VALUE_FOLLOW_UP.test(message.text) ||
          PAYMENT_FOLLOW_UP.test(message.text) ||
          COMBINED_VALUE_PAYMENT_FOLLOW_UP.test(message.text)),
    );
  if (clarificationWasAlreadyAnswered) return null;
  if (
    !VALUE_FOLLOW_UP.test(current) &&
    !INSTALLMENT_VALUE_FOLLOW_UP.test(current) &&
    !PAYMENT_FOLLOW_UP.test(current) &&
    !COMBINED_VALUE_PAYMENT_FOLLOW_UP.test(current)
  )
    return null;
  if (wasPendingActionSuperseded(messages, clarificationIndex, currentIndex)) return null;

  const original = [...messages.slice(0, clarificationIndex)]
    .reverse()
    .find((message) => message.role === "user")
    ?.text.trim();
  if (!original || !FINANCIAL_ORIGINAL.test(original)) return null;
  return {
    kind: "pending",
    originalText: original,
    combinedText: combineExpenseClarification(original, current),
  };
}
