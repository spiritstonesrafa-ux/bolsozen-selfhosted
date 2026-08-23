export type ConversationTextMessage = {
  role: "user" | "assistant";
  text: string;
};

export type PendingCardResolution =
  { kind: "pending"; originalText: string; combinedText: string } | { kind: "cancelled" } | null;

import { isPendingCancellation, wasPendingActionSuperseded } from "@/lib/pending-action-safety";

const FOLLOW_UP_SHAPE =
  /^(?:(?:foi|usei|paguei)\s+(?:o|a|com)?\s*|no\s+)?[\p{L}][\p{L}\s-]{1,59}[.!?]?$/iu;
const FINANCIAL_ORIGINAL =
  /\b(?:gastei|comprei|paguei|abasteci|registre|registrar|despesa|compra)\b/i;

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Reconstructs a deterministic card clarification from the user's own chat history.
 * No process-global state is used: the caller supplies the authenticated conversation.
 */
export function findPendingCardResolution(
  messages: ConversationTextMessage[],
  currentText: string,
): PendingCardResolution {
  const current = currentText.trim();
  if (!FOLLOW_UP_SHAPE.test(current)) return null;

  const currentIndex = messages.length - 1;
  const clarificationIndex = messages
    .slice(0, currentIndex)
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(
      ({ message }) =>
        message.role === "assistant" &&
        /qual cartao|cartoes? ativos|cartao esta desativado|nao encontrei o cartao|escolha outro cartao|forma de pagamento/i.test(
          fold(message.text),
        ),
    )?.index;
  if (clarificationIndex === undefined) return null;

  if (isPendingCancellation(current)) return { kind: "cancelled" };
  if (wasPendingActionSuperseded(messages, clarificationIndex, currentIndex)) return null;

  const original = [...messages.slice(0, clarificationIndex)]
    .reverse()
    .find((message) => message.role === "user" && FINANCIAL_ORIGINAL.test(message.text))
    ?.text.trim();
  if (!original || !FINANCIAL_ORIGINAL.test(original)) return null;
  // A card clarification can be nested inside a payment-method clarification:
  // original purchase -> "cartão" -> "Qual cartão?" -> "Nubank". Keep the
  // intermediate answer when rebuilding the deterministic intent.
  const intermediatePayment = [...messages.slice(0, clarificationIndex)]
    .reverse()
    .find(
      (message) =>
        message.role === "user" &&
        message.text.trim() !== original &&
        /^(?:foi\s+)?(?:cart[aã]o|cr[eé]dito)$/iu.test(message.text.trim()),
    )
    ?.text.trim();
  const context = intermediatePayment ? `${original} ${intermediatePayment}` : original;
  return { kind: "pending", originalText: original, combinedText: `${context} ${current}` };
}
