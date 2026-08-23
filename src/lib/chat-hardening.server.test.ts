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
});
