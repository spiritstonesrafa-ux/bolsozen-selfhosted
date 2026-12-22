import { z } from "zod";

export const FINANCIAL_CATEGORIES = [
  "Mercado",
  "Transporte",
  "Moradia",
  "Alimenta\u00e7\u00e3o",
  "Sa\u00fade",
  "Lazer",
  "Educa\u00e7\u00e3o",
  "Assinaturas",
  "Combust\u00edvel",
  "Sal\u00e1rio",
  "Outros",
] as const;

export type FinancialCategory = (typeof FINANCIAL_CATEGORIES)[number];

const CATEGORY_ALIASES: Record<string, FinancialCategory> = {
  groceries: "Mercado",
  grocery: "Mercado",
  market: "Mercado",
  mercado: "Mercado",
  supermercado: "Mercado",
  food: "Alimenta\u00e7\u00e3o",
  alimentacao: "Alimenta\u00e7\u00e3o",
  restaurante: "Alimenta\u00e7\u00e3o",
  salary: "Sal\u00e1rio",
  salario: "Sal\u00e1rio",
  subscription: "Assinaturas",
  subscriptions: "Assinaturas",
  assinatura: "Assinaturas",
  assinaturas: "Assinaturas",
  compras: "Mercado",
  "compras de mercado": "Mercado",
  lanche: "Alimenta\u00e7\u00e3o",
  comida: "Alimenta\u00e7\u00e3o",
  almoco: "Alimenta\u00e7\u00e3o",
  jantar: "Alimenta\u00e7\u00e3o",
  transporte: "Transporte",
  combustivel: "Combust\u00edvel",
  gasolina: "Combust\u00edvel",
  etanol: "Combust\u00edvel",
  alcool: "Combust\u00edvel",
  diesel: "Combust\u00edvel",
  gnv: "Combust\u00edvel",
  abastecimento: "Combust\u00edvel",
  posto: "Combust\u00edvel",
};

function categoryKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeFinancialCategory(value: string): FinancialCategory {
  const key = categoryKey(value);
  if (/(comida|lanche|almoco|jantar|refeicao).*(posto|gasolina)/.test(key)) return "Alimentação";
  if (/combustivel|gasolina|etanol|alcool|diesel|\bgnv\b|abastec|\bposto\b/.test(key))
    return "Combustível";
  const direct = FINANCIAL_CATEGORIES.find((category) => categoryKey(category) === key);
  return direct ?? CATEGORY_ALIASES[key] ?? "Outros";
}

export function findFinancialCategoryInText(value: string): FinancialCategory | undefined {
  const key = categoryKey(value);
  if (/(comida|lanche|almoco|jantar|refeicao).*(posto|gasolina)/.test(key)) return "Alimentação";
  const candidates = [
    ...FINANCIAL_CATEGORIES.map((category) => [categoryKey(category), category] as const),
    ...Object.entries(CATEGORY_ALIASES),
  ].sort(([left], [right]) => right.length - left.length);
  return candidates.find(([candidate]) =>
    new RegExp(`(?:^|\\s)${candidate}(?:$|\\s)`).test(key),
  )?.[1];
}
export const financialCategorySchema = z
  .string()
  .trim()
  .min(1)
  .transform(normalizeFinancialCategory);
export const positiveAmountSchema = z
  .number()
  .finite()
  .min(0.01, "Informe um valor de pelo menos R$ 0,01.");

export function normalizeFinancialDate(value?: string): string | undefined {
  if (!value) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return undefined;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }

  return value.trim();
}

export const financialDateSchema = z.string().trim().transform(normalizeFinancialDate).optional();
