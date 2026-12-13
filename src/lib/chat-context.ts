export const CHAT_CONTEXT_MAX_MESSAGES = 20;
export const CHAT_CONTEXT_MAX_CHARS = 30_000;

type ContextMessage = {
  role?: string;
  parts?: Array<{ type?: unknown; text?: unknown }>;
};

function messageChars(message: ContextMessage): number {
  return (message.parts ?? []).reduce(
    (total, part) =>
      total + (part.type === "text" && typeof part.text === "string" ? part.text.length : 0),
    0,
  );
}

export function selectChatContext<T extends ContextMessage>(messages: readonly T[]): T[] {
  if (messages.length === 0) return [];

  const selected: T[] = [];
  let totalChars = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    const chars = messageChars(message);
    const isNewest = selected.length === 0;
    if (
      !isNewest &&
      (selected.length >= CHAT_CONTEXT_MAX_MESSAGES || totalChars + chars > CHAT_CONTEXT_MAX_CHARS)
    ) {
      break;
    }
    selected.push(message);
    totalChars += chars;
  }

  return selected.reverse();
}
