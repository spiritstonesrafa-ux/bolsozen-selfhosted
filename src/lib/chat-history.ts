import type { Json } from "@/integrations/supabase/types";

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
  metadata?: Json;
};

type PersistedChatContent =
  { parts: { type: string; text?: string }[]; metadata?: Json } | { type: string; text?: string }[];

function decodeContent(content: unknown): {
  parts: { type: string; text?: string }[];
  metadata?: Json;
} {
  if (Array.isArray(content)) return { parts: content as { type: string; text?: string }[] };
  if (content && typeof content === "object" && "parts" in content) {
    const persisted = content as Extract<PersistedChatContent, { parts: unknown }>;
    return persisted.metadata !== undefined
      ? { parts: persisted.parts, metadata: persisted.metadata }
      : { parts: persisted.parts };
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
