import { describe, expect, it } from "vitest";
import { normalizeFinancialCategory } from "@/lib/financial-validation";
import {
  needsPaymentMethodClarification,
  resolvePaymentFromText,
} from "@/lib/zen-payment-resolution";

const cards = [
  {
    id: "00000000-0000-0000-0000-000000000001",
    name: "Nubank",
    active: true,
    closingDay: 10,
    dueDay: 20,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "00000000-0000-0000-0000-000000000002",
    name: "Santander",
    active: true,
    closingDay: 20,
    dueDay: 28,
    createdAt: "",
    updatedAt: "",
  },
  {
    id: "00000000-0000-0000-0000-000000000003",
    name: "Mercado Pago",
    active: true,
    closingDay: 15,
    dueDay: 28,
    createdAt: "",
    updatedAt: "",
  },
];

const namedCards = [
  { ...cards[0]!, id: "nubank", name: "Nubank" },
  { ...cards[1]!, id: "xp", name: "XP" },
];

describe("Zen fuel and payment resolution", () => {
  it.each([
    "gastei 130 reais no cinema",
    "gastei 80 reais no mercado",
    "gastei 50 reais no restaurante",
    "gastei 40 reais no posto",
    "gastei 80 reais na Amazon",
    "gastei 55 reais na Kabum",
    "gastei 90 reais na Cacau Show",
    "gastei 42 reais no iFood",
    "gastei 35 reais no McDonald's",
    "gastei 120 reais no Mercado Livre",
    "comprei 70 reais na Shopee",
    "gastei 48 reais na Drogasil",
    "gastei 150 reais no Carrefour",
    "gastei 30 reais na padaria do João",
  ])("keeps a location out of card resolution: %s", (text) => {
    const resolution = resolvePaymentFromText(text, cards);
    expect(resolution).toMatchObject({
      paymentMethod: null,
      cardId: null,
      cardName: null,
      unknownCardName: null,
    });
    expect(needsPaymentMethodClarification(text, resolution)).toBe(true);
  });

  it.each([
    ["gastei 80 reais no Nubank", namedCards[0]!.id],
    ["gastei 80 reais no XP", namedCards[1]!.id],
    ["gastei 80 reais no cartão Nubank", namedCards[0]!.id],
    ["gastei 80 reais no cartão XP", namedCards[1]!.id],
  ])("keeps an exact registered card resolvable: %s", (text, cardId) => {
    expect(resolvePaymentFromText(text, namedCards)).toMatchObject({
      paymentMethod: "credit_card",
      cardId,
      unknownCardName: null,
    });
  });

  it("requires an explicit card signal for an unknown card", () => {
    expect(resolvePaymentFromText("gastei 80 reais no cartão Santander", namedCards)).toMatchObject(
      {
        paymentMethod: "credit_card",
        cardId: null,
        unknownCardName: "santander",
      },
    );
    expect(resolvePaymentFromText("gastei 80 reais na Amazon", cards).unknownCardName).toBeNull();
  });

  it.each([
    ["gastei 80 reais na Amazon no Nubank", namedCards[0]!.id, "credit_card"],
    ["gastei 55 reais na Kabum no cartão XP", namedCards[1]!.id, "credit_card"],
    ["gastei 90 reais na Cacau Show no Pix", null, "pix"],
    ["gastei 60 reais na Amazon no débito", null, "debit_card"],
    ["gastei 40 reais na padaria em dinheiro", null, "cash"],
  ])("separates merchant from payment method: %s", (text, cardId, paymentMethod) => {
    expect(resolvePaymentFromText(text, namedCards)).toMatchObject({
      cardId,
      paymentMethod,
      unknownCardName: null,
    });
  });
  it.each([
    "abasteci 100",
    "80 de gasolina",
    "70 de etanol",
    "diesel 200",
    "GNV 50",
    "gastei 100 no posto",
  ])("recognizes fuel: %s", (text) => expect(normalizeFinancialCategory(text)).toBe("Combustível"));

  it("does not classify food at a gas station as fuel", () => {
    expect(normalizeFinancialCategory("comprei comida no posto")).toBe("Alimentação");
  });

  it("resolves a named card case-insensitively", () => {
    expect(resolvePaymentFromText("abasteci 100 no NUBANK", cards)).toMatchObject({
      paymentMethod: "credit_card",
      cardId: cards[0]!.id,
    });
  });

  it("asks for a choice when generic credit has multiple cards", () => {
    expect(resolvePaymentFromText("gastei 120 no cartão", cards).needsCardChoice).toBe(true);
  });

  it("selects the only card for generic credit", () => {
    expect(resolvePaymentFromText("gastei 120 no cartão", [cards[0]!]).cardId).toBe(cards[0]!.id);
  });

  it("does not invent a card when none exists", () => {
    expect(resolvePaymentFromText("gastei 120 no cartão", []).cardId).toBeNull();
    expect(resolvePaymentFromText("gastei 120 no cartão", []).paymentMethod).toBe("credit_card");
  });

  it.each([
    "Comprei 600 reais no mercado no Santander",
    "Comprei 600 reais no mercado no cartão Santander",
    "Comprei 600 reais no mercado no cartão do Santander",
    "Comprei 600 reais no mercado no meu cartão Santander",
    "Comprei 600 reais no mercado no crédito do Santander",
    "paguei com o cartão Santander",
  ])("prioritizes an exact named card over generic credit: %s", (text) => {
    expect(resolvePaymentFromText(text, cards)).toMatchObject({
      paymentMethod: "credit_card",
      cardId: cards[1]!.id,
      cardName: "Santander",
      needsCardChoice: false,
    });
  });

  it("recognizes multi-word Mercado Pago without confusing the category", () => {
    expect(
      resolvePaymentFromText("gastei 10 reais no mercado no Mercado Pago", cards),
    ).toMatchObject({
      paymentMethod: "credit_card",
      cardId: cards[2]!.id,
      cardName: "Mercado Pago",
    });
  });

  it("does not treat a category followed by a date word as a card", () => {
    expect(resolvePaymentFromText("gastei 100 reais no mercado hoje", cards)).toMatchObject({
      paymentMethod: null,
      cardId: null,
      unknownCardName: null,
    });
  });

  it.each(["gastei 20 reais na farmácia hoje", "gastei 21 reais no restaurante hoje"])(
    "does not treat a normal complement followed by a date as a card: %s",
    (text) => {
      expect(resolvePaymentFromText(text, cards)).toMatchObject({
        paymentMethod: null,
        cardId: null,
        unknownCardName: null,
      });
    },
  );

  it.each([
    "gastei 73 reais no lazer",
    "gastei 74 reais na alimentação",
    "gastei 75 reais na educação",
    "gastei 76 reais na saúde",
  ])("does not treat a canonical category as a card: %s", (text) => {
    expect(resolvePaymentFromText(text, cards)).toMatchObject({
      paymentMethod: null,
      cardId: null,
      unknownCardName: null,
    });
  });

  it("returns an unknown named card instead of asking generic ambiguity", () => {
    expect(resolvePaymentFromText("gastei 80 no cartão PicPay", cards)).toMatchObject({
      paymentMethod: "credit_card",
      unknownCardName: "picpay",
      needsCardChoice: false,
    });
  });

  it("keeps generic credit ambiguous with multiple cards", () => {
    expect(resolvePaymentFromText("gastei 120 no cartão", cards)).toMatchObject({
      paymentMethod: "credit_card",
      cardId: null,
      needsCardChoice: true,
    });
  });

  it.each(["abasteci 100 no Santander", "abasteci 100 no cartão Santander"])(
    "resolves fuel with a named card: %s",
    (text) => {
      expect(resolvePaymentFromText(text, cards)).toMatchObject({
        paymentMethod: "credit_card",
        cardId: cards[1]!.id,
      });
    },
  );

  it.each(["abasteci 100 no Pix", "abasteci 100 no débito", "abasteci 100 em dinheiro"])(
    "keeps non-credit fuel payment cardless: %s",
    (text) => expect(resolvePaymentFromText(text, cards).cardId).toBeNull(),
  );

  it("resolves the only active card by due day", () => {
    expect(
      resolvePaymentFromText("comprei 50 no cartão que vence dia 28", [cards[0]!, cards[1]!]),
    ).toMatchObject({
      paymentMethod: "credit_card",
      cardId: cards[1]!.id,
      cardName: "Santander",
    });
  });

  it("asks for clarification when two active cards share a due day", () => {
    expect(resolvePaymentFromText("comprei 50 no crédito que vence dia 28", cards)).toMatchObject({
      paymentMethod: "credit_card",
      needsCardChoice: true,
      cardId: null,
    });
  });

  it("rejects an absent or inactive due-day card without inventing one", () => {
    expect(resolvePaymentFromText("comprei 50 no cartão que vence dia 25", cards)).toMatchObject({
      dueDayNoMatch: 25,
      cardId: null,
    });
    expect(
      resolvePaymentFromText("comprei 50 no cartão que vence dia 28", [
        { ...cards[1]!, active: false },
      ]),
    ).toMatchObject({ dueDayNoMatch: 28, cardId: null });
  });

  it("detects consistent and conflicting name plus due-day declarations", () => {
    expect(resolvePaymentFromText("comprei 50 no Santander que vence dia 28", cards).cardId).toBe(
      cards[1]!.id,
    );
    expect(resolvePaymentFromText("comprei 50 no Santander que vence dia 20", cards)).toMatchObject(
      {
        cardId: null,
        dueDayConflict: { cardName: "Santander", actualDueDay: 28, requestedDueDay: 20 },
      },
    );
  });

  it("keeps commitment due-day language separate from card due-day language", () => {
    expect(resolvePaymentFromText("Netflix vence dia 10", cards)).toMatchObject({
      paymentMethod: null,
      cardId: null,
      dueDayNoMatch: null,
    });
  });
});
