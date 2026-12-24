import { getLocalDateString, shiftCivilDate } from "./local-date";
import { isPendingCancellation, wasPendingActionSuperseded } from "@/lib/pending-action-safety";

export type DeleteConversationMessage = {
  role: "user" | "assistant";
  text: string;
  metadata?: unknown;
};

export type PendingDeleteResolution =
  | { kind: "pending"; combinedText: string }
  | { kind: "confirmation"; transactionId: string; version: string }
  | { kind: "cancelled" }
  | null;

const AMOUNT_FOLLOW_UP =
  /^(?:o\s+de\s+)?(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?[.!?]?$/i;
const DELETE_WORDS =
  /\b(?:apagar|apague|apaga|excluir|exclua|exclui|remover|remova|remove|deletar|delete|deleta)\b/i;
const AMBIGUITY_RESPONSE = /mais de um lan[cç]amento correspondente/i;
const DELETE_COMPLETED = /exclu[ií]|n[aã]o exclu[ií]|n[aã]o est[aá] mais dispon[ií]vel|mudou/i;
function confirmPhrase(text: string) {
  return text.toLowerCase().replace(/\s+/g, "").replace(/[.!]$/, "");
}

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

  const ambiguityIndex = previousMessages
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(
      ({ message }) => message.role === "assistant" && AMBIGUITY_RESPONSE.test(message.text),
    )?.index;

  const confirmation = [...previousMessages]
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

  const confirmationIsActive =
    confirmation !== undefined && !hasNewerAmbiguity && confirmation.index === currentIndex - 1;

  const ambiguityIsActive =
    ambiguityIndex !== undefined &&
    (confirmation === undefined || ambiguityIndex > confirmation.index) &&
    !wasPendingActionSuperseded(messages, ambiguityIndex, currentIndex) &&
    !previousMessages
      .slice(ambiguityIndex + 1)
      .some(
        (message) =>
          isPendingCancellation(message.text) ||
          (message.role === "assistant" && DELETE_COMPLETED.test(message.text)),
      );

  if (isPendingCancellation(current) && (confirmationIsActive || ambiguityIsActive)) {
    return { kind: "cancelled" };
  }
  if (confirmationIsActive && confirmation) {
    const meta = confirmation.message.metadata as Record<string, unknown>;
    const version = meta["deleteVersion"];
    const phrase = meta["deletePhrase"];
    const expires = meta["expiresAt"];
    const dated =
      meta["deleteDate"] === shiftCivilDate(getLocalDateString(), -1) &&
      typeof phrase === "string" &&
      confirmPhrase(current) === confirmPhrase(phrase + " de ontem");
    if (
      typeof version === "string" &&
      typeof expires === "number" &&
      expires > Date.now() &&
      (/^(?:sim|confirmo)[.!]?$/i.test(current) ||
        dated ||
        (typeof phrase === "string" && confirmPhrase(current) === confirmPhrase(phrase)))
    ) {
      return { kind: "confirmation", transactionId: deleteTransactionId(meta)!, version };
    }
  }

  if (ambiguityIndex === undefined || !ambiguityIsActive || !AMOUNT_FOLLOW_UP.test(current)) {
    return null;
  }

  const original = [...messages.slice(0, ambiguityIndex)]
    .reverse()
    .find((message) => message.role === "user" && DELETE_WORDS.test(message.text))
    ?.text.trim();
  return original ? { kind: "pending", combinedText: `${original} ${current}` } : null;
}
