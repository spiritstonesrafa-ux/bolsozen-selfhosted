import { isPendingCancellation, wasPendingActionSuperseded } from "@/lib/pending-action-safety";

export type RecurringClarificationMessage = { role: "user" | "assistant"; text: string };
export type PendingRecurringClarification =
  { kind: "pending"; combinedText: string } | { kind: "cancelled" } | null;

const CREATE_RECURRING =
  /\b(?:recorr[eê]ncia|recorrente|assinatura|todo\s+m[eê]s|todo\s+dia|mensal(?:mente)?)\b/i;
const VALUE_OR_SCHEDULE =
  /(?:r\$\s*)?\d[\d.,]*\s*(?:reais?|rs?)?|\b(?:todo\s+(?:o\s+)?dia|dia)\s+\d{1,2}\b/i;
const FOLLOW_UP =
  /^(?:r\$\s*)?\d[\d.,]*\s*(?:reais?|rs?)?(?:\s+todo\s+(?:o\s+)?dia\s+\d{1,2})?[.!?]?$/i;
const SCHEDULE_FOLLOW_UP = /^(?:todo\s+(?:o\s+)?dia|dia)\s+\d{1,2}[.!?]?$/i;

export function findPendingRecurringClarification(
  messages: RecurringClarificationMessage[],
  currentText: string,
): PendingRecurringClarification {
  const current = currentText.trim();
  const currentIndex = messages.length - 1;
  const clarificationIndex = messages
    .slice(0, currentIndex)
    .map((message, index) => ({ message, index }))
    .reverse()
    .find(
      ({ message }) =>
        message.role === "assistant" &&
        /qual.*(?:valor|dia)|informe.*(?:valor|dia)|em que dia|quanto.*(?:valor|mensal)/i.test(
          message.text,
        ),
    )?.index;
  if (clarificationIndex === undefined) return null;
  if (isPendingCancellation(current)) return { kind: "cancelled" };
  if (!FOLLOW_UP.test(current) && !SCHEDULE_FOLLOW_UP.test(current)) return null;
  if (wasPendingActionSuperseded(messages, clarificationIndex, currentIndex)) return null;
  const original = [...messages.slice(0, clarificationIndex)]
    .reverse()
    .find((message) => message.role === "user")
    ?.text.trim();
  if (!original || !CREATE_RECURRING.test(original)) return null;
  if (!VALUE_OR_SCHEDULE.test(current)) return null;
  return { kind: "pending", combinedText: `${original} ${current}` };
}
