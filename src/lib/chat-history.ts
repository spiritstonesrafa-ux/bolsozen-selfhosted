export type PersistedChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: unknown;
  created_at: string;
};

export type ChatHistoryMessage = {
  id: string;
  role: "user" | "assistant";
  parts: { type: string; text?: string }[];
  metadata?: unknown;
};

type PersistedChatContent =
  | { parts: { type: string; text?: string }[]; metadata?: unknown }
  | { type: string; text?: string }[];

function decodeContent(content: unknown): {
  parts: { type: string; text?: string }[];
  metadata?: unknown;
} {
  if (Array.isArray(content)) return { parts: content as { type: string; text?: string }[] };
  if (content && typeof content === "object" && "parts" in content) {
    const persisted = content as Extract<PersistedChatContent, { parts: unknown }>;
    return { parts: persisted.parts, metadata: persisted.metadata };
  }
  return { parts: [] };
}

/** Selects the newest bounded window, then restores the UI's chronological order. */
export function latestChatMessages(
  rows: PersistedChatMessage[],
  limit = 200,
): ChatHistoryMessage[] {
  return [...rows]
    .sort(
      (left, right) =>
        right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id),
    )
    .slice(0, limit)
    .reverse()
    .map((row) => ({ id: row.id, role: row.role, ...decodeContent(row.content) }));
}
