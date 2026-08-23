import { isPendingCancellation } from "@/lib/pending-action-safety";

export type DeleteConversationMessage = {
  role: "user" | "assistant";
  text: string;
  metadata?: unknown;
};

export type PendingDeleteResolution =
  | { kind: "pending"; combinedText: string }
  | { kind: "confirmation"; transactionId: string }
  | { kind: "cancelled" }
  | null;

const AMOUNT_FOLLOW_UP =
  /^(?:o\s+de\s+)?(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?[.!?]?$/i;
const DELETE_WORDS =
  /\b(?:apagar|apague|apaga|excluir|exclua|exclui|remover|remova|remove|deletar|delete|deleta)\b/i;
const AMBIGUITY_RESPONSE = /mais de um lan[cç]amento correspondente/i;
const VAGUE_CONFIRMATION = /^\s*(?:sim|ok|pode|isso|beleza)\s*[.!]?\s*$/i;

function deleteTransactionId(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const value = (metadata as { deleteTransactionId?: unknown }).deleteTransactionId;
  return typeof value === "string" && value ? value : null;
}

export function findPendingDeleteClarification(
  messages: DeleteConversationMessage[],
  currentText: string,
): PendingDeleteResolution {
  const current = currentText.trim();
  const currentIndex =
    messages.at(-1)?.role === "user" && messages.at(-1)?.text === currentText
      ? messages.length - 1
      : messages.length;
  const previousMessages = messages.slice(0, currentIndex);
  const hasDeletePending = previousMessages.some(
    (message) =>
      (message.role === "assistant" && deleteTransactionId(message.metadata) !== null) ||
      (message.role === "assistant" && AMBIGUITY_RESPONSE.test(message.text)),
  );
  if (isPendingCancellation(current) && hasDeletePending) return { kind: "cancelled" };

  const ambiguityIndex = messages
    .slice(0, currentIndex)
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(
      ({ message }) => message.role === "assistant" && AMBIGUITY_RESPONSE.test(message.text),
    )?.index;

  const confirmation = [...messages.slice(0, currentIndex)]
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(
      ({ message }) =>
        message.role === "assistant" && deleteTransactionId(message.metadata) !== null,
    );
  const hasNewerAmbiguity =
    confirmation !== undefined &&
    ambiguityIndex !== undefined &&
    ambiguityIndex > confirmation.index;
  if (
    confirmation &&
    !hasNewerAmbiguity &&
    messages
      .slice(confirmation.index + 1, currentIndex)
      .some(
        (message) =>
          isPendingCancellation(message.text) ||
          (message.role === "assistant" && /n[aã]o exclu[ií]/i.test(message.text)),
      )
  ) {
    return null;
  }
  if (confirmation && !hasNewerAmbiguity && VAGUE_CONFIRMATION.test(current)) {
    return {
      kind: "confirmation",
      transactionId: deleteTransactionId(confirmation.message.metadata)!,
    };
  }

  if (ambiguityIndex === undefined || !AMOUNT_FOLLOW_UP.test(current)) return null;

  const original = [...messages.slice(0, ambiguityIndex)]
    .reverse()
    .find((message) => message.role === "user" && DELETE_WORDS.test(message.text))
    ?.text.trim();
  return original ? { kind: "pending", combinedText: `${original} ${current}` } : null;
}
