import { describe, expect, it } from "vitest";
import { findPendingRecurringClarification } from "@/lib/zen-recurring-clarification";

describe("recurring clarification", () => {
  it("combines a natural amount and schedule follow-up", () => {
    expect(
      findPendingRecurringClarification(
        [
          { role: "user", text: "Crie uma recorrência para a assinatura da Netflix" },
          { role: "assistant", text: "Qual o valor e em que dia do mês você paga?" },
          { role: "user", text: "55 reais todo dia 10" },
        ],
        "55 reais todo dia 10",
      ),
    ).toEqual({
      kind: "pending",
      combinedText: "Crie uma recorrência para a assinatura da Netflix 55 reais todo dia 10",
    });
  });

  it("accepts a bare amount when only the amount was requested", () => {
    expect(
      findPendingRecurringClarification(
        [
          { role: "user", text: "Todo mês dia 4 eu pago a assinatura do GPT" },
          { role: "assistant", text: "Qual o valor da recorrência?" },
          { role: "user", text: "99" },
        ],
        "99",
      ),
    ).toMatchObject({ kind: "pending" });
  });

  it("matches the exact production clarification response", () => {
    expect(
      findPendingRecurringClarification(
        [
          { role: "user", text: "Crie uma recorrência para a assinatura da Netflix" },
          { role: "assistant", text: "Em que dia do mês você paga essa recorrência?" },
          { role: "user", text: "55 reais todo dia 10" },
        ],
        "55 reais todo dia 10",
      ),
    ).toMatchObject({ kind: "pending" });
  });

  it("does not revive a cancelled recurring action", () => {
    expect(
      findPendingRecurringClarification(
        [
          { role: "user", text: "Crie uma recorrência para a assinatura da Netflix" },
          { role: "assistant", text: "Qual o valor e em que dia do mês você paga?" },
          { role: "user", text: "Esquece isso" },
          { role: "assistant", text: "Tudo bem, não registrei nada." },
          { role: "user", text: "55 reais todo dia 10" },
        ],
        "55 reais todo dia 10",
      ),
    ).toBeNull();
  });
});
