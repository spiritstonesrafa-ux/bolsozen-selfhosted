import { describe, expect, it } from "vitest";
import { isFreshExplicitFinancialIntent } from "@/lib/zen-pending-priority";

describe("pending context priority", () => {
  it.each([
    "Quanto vai vir minha fatura do Nubank?",
    "Quando vence o XP?",
    "Quando fecha meu Nubank?",
    "Minha fatura do XP está paga?",
    "Paguei a fatura do Nubank",
    "Gastei 45 reais no Nubank",
    "Comprei um tênis de 240 reais em 3x no XP",
  ])("recognizes a fresh explicit intent: %s", (text) => {
    expect(isFreshExplicitFinancialIntent(text)).toBe(true);
  });

  it.each(["Nubank", "Foi no Nubank", "no XP", "sim", "foi 80 reais"])(
    "keeps a short pending response eligible: %s",
    (text) => {
      expect(isFreshExplicitFinancialIntent(text)).toBe(false);
    },
  );

  it.each(["Quanto está minha fatura do Nubank?", "Quanto tenho de cartão para pagar este mês?"])(
    "keeps complete card queries fresh: %s",
    (text) => {
      expect(isFreshExplicitFinancialIntent(text)).toBe(true);
    },
  );

  it.each(["foi no cartão XP", "foi no Nubank", "pode colocar no XP"])(
    "keeps card answers eligible for pending context: %s",
    (text) => {
      expect(isFreshExplicitFinancialIntent(text)).toBe(false);
    },
  );
});

it.each([
  "Quanto gastei com mercado este mês?",
  "Quanto gastei com restaurante hoje?",
  "Quanto gastei com mercado ontem?",
  "Quanto recebi de salário este mês?",
  "Qual foi meu maior gasto este mês?",
  "Em qual categoria eu mais gastei este mês?",
  "Quanto gasto com recorrências?",
])("keeps explicit financial queries out of stale pending context: %s", (text) => {
  expect(isFreshExplicitFinancialIntent(text)).toBe(true);
});

it.each(["Apague o mercado de ontem", "Apague meu último gasto", "Exclua a despesa de 31 reais"])(
  "keeps destructive commands out of stale pending context: %s",
  (text) => {
    expect(isFreshExplicitFinancialIntent(text)).toBe(true);
  },
);

describe("explicit latest edit priority", () => {
  it("EDIT-LATEST-01 keeps a latest edit out of a stale same-day expense context", () => {
    expect(isFreshExplicitFinancialIntent("Troca meu último gasto para Alimentação")).toBe(true);
  });

  it("EDIT-LATEST-02 recognizes explicit latest with a category change", () => {
    expect(isFreshExplicitFinancialIntent("Altera a minha despesa mais recente para Lazer")).toBe(
      true,
    );
  });

  it("EDIT-LATEST-03 keeps a non-latest referenced edit eligible for normal resolution", () => {
    expect(isFreshExplicitFinancialIntent("Troca o mercado de hoje para Alimentação")).toBe(false);
  });

  it("EDIT-LATEST-04 lets explicit latest wording win over stale recent context", () => {
    const staleRecentText = "Gastei 60 reais hoje no mercado";
    const current = "Troca meu último gasto para Alimentação";
    expect(isFreshExplicitFinancialIntent(current)).toBe(true);
    expect(isFreshExplicitFinancialIntent(`${staleRecentText} ${current}`)).toBe(true);
  });

  it("EDIT-LATEST-05 lets explicit latest wording invalidate unrelated pending context", () => {
    expect(
      isFreshExplicitFinancialIntent("Muda o meu lançamento mais recente para Transporte"),
    ).toBe(true);
  });
});
