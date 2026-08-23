import { describe, expect, it } from "vitest";
import { classifyBudgetIntent } from "@/lib/financial-budget-intent.server";
import { cleanRecurringDescription } from "@/lib/financial-intent-router.server";

describe("natural budget phrasing", () => {
  it.each([
    "Defina um orçamento de 500 para alimentação",
    "Coloca 500 reais de orçamento para alimentação",
    "Coloque 500 reais de orçamento para alimentação",
    "Quero colocar 500 reais de orçamento para alimentação",
    "Coloca um orçamento de 700 reais para mercado",
  ])("recognizes %s as a budget write", (text) => {
    expect(classifyBudgetIntent(text)).toBe("set_budget");
  });

  it("does not route a goal to budget", () => {
    expect(classifyBudgetIntent("Quero guardar 500 reais para uma viagem")).toBeNull();
  });
});

describe("recurrence semantic names", () => {
  it.each([
    ["Crie uma recorrência para assinatura ChatGPT 99 reais todo dia 5", "Assinatura ChatGPT"],
    ["Todo dia 15 pago 59 da Claro Controle", "Claro Controle"],
    ["Todo mês pago 120 reais de internet", "Internet"],
    ["Tenho uma assinatura da Netflix de 55 reais todo dia 10", "Netflix"],
    ["Todo dia 8 pago 90 da academia", "Academia"],
    ["Crie uma recorrência mensal de 35 reais para Spotify", "Spotify"],
    ["Todo mês pago 70 de plano de celular", "Plano de celular"],
    ["Todo dia 20 pago 150 do curso de inglês", "Curso de inglês"],
    ["Crie uma recorrência para assinatura ChatGPT Plus", "Assinatura ChatGPT Plus"],
    ["Todo dia 4 eu pago a assinatura do ChatGPT 99 reais", "ChatGPT"],
    ["Todo dia 15 eu pago a assinatura do Claro Controle 59 reais", "Claro Controle"],
    ["Todo dia 16 eu pago a faculdade 162", "Faculdade"],
    ["Crie uma recorrência de 50 reais para A Casa do Pão todo dia 5", "A Casa do Pão"],
    ["Crie uma recorrência de 80 reais para O Boticário todo dia 10", "O Boticário"],
  ])("normalizes %s", (text, expected) => {
    expect(cleanRecurringDescription(text)).toBe(expected);
  });
});
