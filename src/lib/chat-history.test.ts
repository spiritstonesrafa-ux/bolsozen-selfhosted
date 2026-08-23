import { describe, expect, it } from "vitest";
import { latestChatMessages, type PersistedChatMessage } from "@/lib/chat-history";

function fixtureRows(count: number): PersistedChatMessage[] {
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    return {
      id: `message-${String(number).padStart(3, "0")}`,
      role: number % 2 === 0 ? "assistant" : "user",
      content: [{ type: "text", text: `message-${number}` }],
      created_at: `2026-08-17T12:${String(Math.floor((number - 1) / 60)).padStart(2, "0")}:${String((number - 1) % 60).padStart(2, "0")}.000Z`,
    };
  });
}

describe("chat history window", () => {
  it("keeps the 200 newest messages and presents them chronologically", () => {
    const result = latestChatMessages(fixtureRows(250));
    expect(result).toHaveLength(200);
    expect(result[0]?.parts[0]?.text).toBe("message-51");
    expect(result.at(-1)?.parts[0]?.text).toBe("message-250");
    expect(result.map((message) => message.parts[0]?.text)).toEqual(
      Array.from({ length: 200 }, (_, index) => `message-${index + 51}`),
    );
  });

  it("includes the newest user and assistant messages", () => {
    const result = latestChatMessages(fixtureRows(250));
    expect(result.at(-2)).toMatchObject({ role: "user", id: "message-249" });
    expect(result.at(-1)).toMatchObject({ role: "assistant", id: "message-250" });
  });

  it("uses id as a stable tie-breaker when timestamps match", () => {
    const rows = fixtureRows(3).map((row) => ({
      ...row,
      created_at: "2026-08-17T12:00:00.000Z",
    }));
    expect(latestChatMessages(rows).map((row) => row.id)).toEqual([
      "message-001",
      "message-002",
      "message-003",
    ]);
  });

  it("preserves assistant metadata needed for pending delete confirmation", () => {
    const result = latestChatMessages([
      {
        id: "assistant-1",
        role: "assistant",
        content: {
          parts: [{ type: "text", text: "Encontrei este lançamento." }],
          metadata: { deleteTransactionId: "t1" },
        },
        created_at: "2026-08-17T12:00:00.000Z",
      },
    ]);
    expect(result[0]).toMatchObject({ metadata: { deleteTransactionId: "t1" } });
  });
});
