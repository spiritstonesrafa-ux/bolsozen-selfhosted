import { describe, expect, it } from "vitest";
import { findPendingCardResolution } from "@/lib/zen-card-clarification";

describe("deterministic card clarification", () => {
  const messages = [
    { role: "user" as const, text: "Comprei 600 reais no mercado no cartão" },
    {
      role: "assistant" as const,
      text: "Qual cartão você usou? Mercado Pago, Nubank, Santander.",
    },
    { role: "user" as const, text: "Santander" },
  ];

  it("reconstructs the original transaction from a valid follow-up", () => {
    expect(findPendingCardResolution(messages, "Santander")).toMatchObject({
      kind: "pending",
      originalText: "Comprei 600 reais no mercado no cartão",
      combinedText: "Comprei 600 reais no mercado no cartão Santander",
    });
  });

  it("accepts natural follow-up prefixes", () => {
    expect(findPendingCardResolution(messages, "foi o Santander")?.kind).toBe("pending");
    expect(findPendingCardResolution(messages, "no Santander")?.kind).toBe("pending");
    expect(findPendingCardResolution(messages, "usei Santander")?.kind).toBe("pending");
  });

  it("preserves the payment answer when card clarification is nested", () => {
    expect(
      findPendingCardResolution(
        [
          { role: "user", text: "Ontem gastei 55 reais na padaria" },
          { role: "assistant", text: "Como você pagou? Pix, dinheiro ou algum cartão." },
          { role: "user", text: "cartão" },
          { role: "assistant", text: "Qual cartão você usou? MP, Nubank, XP." },
          { role: "user", text: "Nubank" },
        ],
        "Nubank",
      ),
    ).toMatchObject({
      kind: "pending",
      combinedText: "Ontem gastei 55 reais na padaria cartão Nubank",
    });
  });

  it("recognizes the deployed unknown-card response after accent normalization", () => {
    expect(
      findPendingCardResolution(
        [
          { role: "user", text: "Comprei um videogame no cartão em 8 vezes de 360" },
          {
            role: "assistant",
            text: "Não encontrei o cartão em entre os seus cartões ativos. Escolha outro cartão ou uma forma de pagamento.",
          },
          { role: "user", text: "foi no cartão XP" },
        ],
        "foi no cartão XP",
      ),
    ).toMatchObject({
      kind: "pending",
      combinedText: "Comprei um videogame no cartão em 8 vezes de 360 foi no cartão XP",
    });
  });

  it("supports cancellation without creating a transaction", () => {
    expect(findPendingCardResolution(messages, "deixa pra lá")).toEqual({ kind: "cancelled" });
    expect(findPendingCardResolution(messages, "esquece isso")).toEqual({ kind: "cancelled" });
    expect(findPendingCardResolution(messages, "não quero mais")).toEqual({ kind: "cancelled" });
    expect(findPendingCardResolution(messages, "pode cancelar")).toEqual({ kind: "cancelled" });
  });

  it("does not resurrect a clarification after cancellation", () => {
    const cancelled = [
      ...messages.slice(0, 2),
      { role: "user" as const, text: "esquece isso" },
      { role: "assistant" as const, text: "Tudo bem, não registrei nada." },
      { role: "user" as const, text: "Nubank" },
    ];
    expect(findPendingCardResolution(cancelled, "Nubank")).toBeNull();
  });

  it("does not resurrect a clarification after a fresh query", () => {
    const superseded = [
      ...messages.slice(0, 2),
      { role: "user" as const, text: "Quanto vai vir minha fatura do Nubank?" },
      { role: "assistant" as const, text: "A fatura projetada é de R$ 30,00." },
      { role: "user" as const, text: "sim" },
    ];
    expect(findPendingCardResolution(superseded, "sim")).toBeNull();
  });

  it("does not treat an unrelated standalone message as a pending card answer", () => {
    expect(
      findPendingCardResolution(
        [
          { role: "user", text: "Quanto gastei este mês?" },
          { role: "assistant", text: "Você gastou R$ 100,00." },
          { role: "user", text: "Santander" },
        ],
        "Santander",
      ),
    ).toBeNull();
    expect(
      findPendingCardResolution([{ role: "user", text: "cancela meu lembrete" }], "cancela"),
    ).toBeNull();
  });
});
