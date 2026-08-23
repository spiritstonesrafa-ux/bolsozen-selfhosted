import { describe, expect, it } from "vitest";
import { findPendingExpenseClarification } from "@/lib/zen-expense-clarification";

describe("deterministic expense clarification", () => {
  it("recognizes a combined value and payment follow-up", () => {
    expect(
      findPendingExpenseClarification(
        [
          { role: "user", text: "Comprei uma coisa no mercado" },
          { role: "assistant", text: "Qual foi o valor do gasto?" },
          { role: "user", text: "foi 80 reais no Pix" },
        ],
        "foi 80 reais no Pix",
      ),
    ).toMatchObject({
      kind: "pending",
      originalText: "Comprei uma coisa no mercado",
      combinedText: "Comprei uma coisa no mercado 80 reais no Pix",
    });
  });

  it.each(["foi 80 reais no débito", "foi 80 reais em dinheiro"])(
    "recognizes combined value and payment: %s",
    (followUp) => {
      expect(
        findPendingExpenseClarification(
          [
            { role: "user", text: "Comprei uma coisa no mercado" },
            { role: "assistant", text: "Qual foi o valor do gasto?" },
            { role: "user", text: followUp },
          ],
          followUp,
        ),
      ).toMatchObject({
        kind: "pending",
        combinedText: `Comprei uma coisa no mercado ${followUp.replace(/^foi\s+/i, "")}`,
      });
    },
  );

  it("does not intercept a legitimate edit without a pending clarification", () => {
    expect(
      findPendingExpenseClarification(
        [{ role: "user", text: "foi 80 reais no Pix" }],
        "foi 80 reais no Pix",
      ),
    ).toBeNull();
  });

  it("does not resolve an invalid or missing value", () => {
    const messages = [
      { role: "user" as const, text: "Comprei uma coisa no mercado" },
      { role: "assistant" as const, text: "Qual foi o valor do gasto?" },
    ];
    expect(
      findPendingExpenseClarification(
        [...messages, { role: "user" as const, text: "foi no Pix" }],
        "foi no Pix",
      ),
    ).toMatchObject({ kind: "pending" });
    expect(
      findPendingExpenseClarification(
        [...messages, { role: "user" as const, text: "foi 80 reais no" }],
        "foi 80 reais no",
      ),
    ).toBeNull();
  });

  it("reconstructs a missing-value expense from the next turn", () => {
    expect(
      findPendingExpenseClarification(
        [
          { role: "user", text: "Comprei uma coisa no mercado" },
          { role: "assistant", text: "Qual foi o valor do gasto?" },
          { role: "user", text: "foi 80 reais" },
        ],
        "foi 80 reais",
      ),
    ).toMatchObject({
      kind: "pending",
      combinedText: "Comprei uma coisa no mercado 80 reais",
    });
  });

  it("does not attach an unrelated new financial message", () => {
    expect(
      findPendingExpenseClarification(
        [
          { role: "user", text: "Comprei uma coisa no mercado" },
          { role: "assistant", text: "Qual foi o valor do gasto?" },
          { role: "user", text: "Gastei 50 reais no restaurante" },
        ],
        "Gastei 50 reais no restaurante",
      ),
    ).toBeNull();
  });

  it("does not resurrect a value clarification after cancellation", () => {
    const messages = [
      { role: "user" as const, text: "Gastei no mercado" },
      { role: "assistant" as const, text: "Qual foi o valor do gasto?" },
      { role: "user" as const, text: "esquece isso" },
      { role: "assistant" as const, text: "Tudo bem, não registrei nada." },
      { role: "user" as const, text: "45" },
    ];
    expect(findPendingExpenseClarification(messages, "45")).toBeNull();
  });

  it("accepts a payment-method follow-up after a location clarification", () => {
    expect(
      findPendingExpenseClarification(
        [
          { role: "user", text: "Gastei 130 reais no cinema" },
          {
            role: "assistant",
            text: "Como você pagou os R$ 130,00? Pode ser Pix, dinheiro, débito ou algum cartão.",
          },
          { role: "user", text: "Foi no Nubank" },
        ],
        "Foi no Nubank",
      ),
    ).toMatchObject({
      kind: "pending",
      combinedText: "Gastei 130 reais no cinema no Nubank",
    });
  });

  it.each(["3600 em 10x", "10000 parcelado em 6 vezes", "vou pagar em 10 de 520"])(
    "accepts installment value follow-up: %s",
    (followUp) => {
      expect(
        findPendingExpenseClarification(
          [
            { role: "user", text: "Comprei uma geladeira" },
            { role: "assistant", text: "Qual foi o valor do gasto?" },
            { role: "user", text: followUp },
          ],
          followUp,
        ),
      ).toMatchObject({ kind: "pending", combinedText: `Comprei uma geladeira ${followUp}` });
    },
  );

  it.each([
    ["Comprei uma TV em 10 vezes no MP", "2550", "Comprei uma TV por 2550 em 10 vezes no MP"],
    [
      "Comprei uma TV no MP em 10 vezes",
      "R$ 2.550,00",
      "Comprei uma TV por R$ 2.550,00 em 10 vezes no MP",
    ],
    [
      "Comprei uma televisão grande para a sala em 10x no MP",
      "2550,50",
      "Comprei uma televisão grande para a sala por 2550,50 em 10x no MP",
    ],
  ])(
    "preserves installment and card fields when only the amount is clarified: %s + %s",
    (original, followUp, combinedText) => {
      expect(
        findPendingExpenseClarification(
          [
            { role: "user", text: original },
            { role: "assistant", text: "Qual foi o valor do gasto?" },
            { role: "user", text: followUp },
          ],
          followUp,
        ),
      ).toMatchObject({ kind: "pending", originalText: original, combinedText });
    },
  );

  it("does not resurrect a consumed installment value clarification for a later card follow-up", () => {
    const messages = [
      { role: "user" as const, text: "Comprei uma geladeira" },
      { role: "assistant" as const, text: "Qual foi o valor do gasto?" },
      { role: "user" as const, text: "3600 em 10x" },
      { role: "assistant" as const, text: "Criei o parcelamento de R$ 3.600,00 em 10 parcelas." },
      { role: "user" as const, text: "foi no cartão XP" },
    ];
    expect(findPendingExpenseClarification(messages, "foi no cartão XP")).toBeNull();
  });

  it("does not resurrect a consumed payment clarification for a later edit", () => {
    const messages = [
      { role: "user" as const, text: "Gastei 70 reais hoje no mercado" },
      {
        role: "assistant" as const,
        text: "Como você pagou os R$ 70,00? Pode ser Pix, dinheiro, débito ou algum cartão.",
      },
      { role: "user" as const, text: "Pix" },
      { role: "assistant" as const, text: "Registrei seu gasto de R$ 70,00 em Mercado via Pix." },
      { role: "user" as const, text: "Muda a descrição para almoço" },
    ];

    expect(findPendingExpenseClarification(messages, "Muda a descrição para almoço")).toBeNull();
  });

  it("destroys a payment-method clarification on cancellation", () => {
    expect(
      findPendingExpenseClarification(
        [
          { role: "user", text: "Gastei 130 reais no cinema" },
          {
            role: "assistant",
            text: "Como você pagou os R$ 130,00? Pode ser Pix, dinheiro, débito ou algum cartão.",
          },
          { role: "user", text: "Esquece isso" },
        ],
        "Esquece isso",
      ),
    ).toEqual({ kind: "cancelled" });
  });
});
