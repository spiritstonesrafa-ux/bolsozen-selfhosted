export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

export const PENDING_CANCELLATION =
  /^(?:n[aã]o|cancela(?:r)?|esquece(?: isso)?|deixa pra l[aá]|n[aã]o quero mais|pode cancelar)[.! ]*$/i;

const FRESH_QUERY =
  /\b(?:fatura|vence|vencimento|fecha|fechamento|est[aá]\s+paga|j[aá]\s+paguei|quanto\s+paguei|pagamento\s+registrado)\b/i;
const FRESH_CARD_QUERY =
  /\b(?:quanto|qual)\b.*\b(?:cart[aã]o|cartoes|cartões)\b|\b(?:cart[aã]o|cartoes|cartões)\b.*\b(?:quanto|qual|pagar|pago)\b/i;
const FRESH_WRITE = /\b(?:comprei|gastei|passei|abasteci|abastecer|coloquei|paguei)\b/i;
const FINANCIAL_AMOUNT =
  /(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?/i;

export function isPendingCancellation(text: string): boolean {
  return PENDING_CANCELLATION.test(text.trim());
}

function isFreshFinancialIntent(text: string): boolean {
  return (
    FRESH_QUERY.test(text) ||
    FRESH_CARD_QUERY.test(text) ||
    (FRESH_WRITE.test(text) && FINANCIAL_AMOUNT.test(text))
  );
}

export function wasPendingActionSuperseded(
  messages: Array<{ role: "user" | "assistant"; text: string }>,
  startIndex: number,
  endIndex: number,
): boolean {
  return messages
    .slice(startIndex + 1, endIndex)
    .some(
      (message) =>
        message.role === "user" &&
        (isPendingCancellation(message.text) || isFreshFinancialIntent(message.text)),
    );
}
