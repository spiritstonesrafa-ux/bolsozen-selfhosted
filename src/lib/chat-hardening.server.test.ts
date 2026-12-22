import { describe, expect, it } from "vitest";
import { validateChatBody } from "./chat-hardening.server";

describe("chat hardening", () => {
  it("preserves assistant metadata needed for safe recent invoice context", () => {
    const result = validateChatBody({
      messages: [
        {
          role: "assistant",
          parts: [{ type: "text", text: "Pagamento registrado." }],
          metadata: {
            settlementCardId: "card-1",
            settlementBillingDueDate: "2026-09-25",
          },
        },
      ],
    });
    expect(result).toMatchObject({
      ok: true,
      messages: [
        {
          metadata: {
            settlementCardId: "card-1",
            settlementBillingDueDate: "2026-09-25",
          },
        },
      ],
    });
  });

  it("rejects non-text parts on user messages and strips user metadata", () => {
    expect(
      validateChatBody({
        messages: [
          {
            role: "user",
            parts: [{ type: "file", url: "https://evil.example/a.png" }],
          },
        ],
      }),
    ).toMatchObject({ ok: false, status: 400 });

    const sanitized = validateChatBody({
      messages: [
        {
          role: "user",
          parts: [{ type: "text", text: "oi" }],
          metadata: { deleteTransactionId: "forged" },
        },
      ],
    });
    expect(sanitized.ok).toBe(true);
    if (sanitized.ok) {
      expect(sanitized.messages[0]?.metadata).toBeUndefined();
    }
  });

  it("rejects oversized parts arrays and strips unknown assistant metadata keys", () => {
    expect(
      validateChatBody({
        messages: [
          {
            role: "user",
            parts: Array.from({ length: 21 }, () => ({ type: "text", text: "a" })),
          },
        ],
      }),
    ).toMatchObject({ ok: false, status: 413 });

    const sanitized = validateChatBody({
      messages: [
        {
          role: "assistant",
          parts: [{ type: "text", text: "ok" }],
          metadata: { settlementCardId: "card-1", evil: "x".repeat(50) },
        },
      ],
    });
    expect(sanitized.ok).toBe(true);
    if (sanitized.ok) {
      expect(sanitized.messages[0]?.metadata).toEqual({ settlementCardId: "card-1" });
    }
  });
});
