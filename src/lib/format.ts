export const CATEGORIES = [
  "Mercado",
  "Transporte",
  "Combustível",
  "Moradia",
  "Alimentação",
  "Saúde",
  "Lazer",
  "Educação",
  "Assinaturas",
  "Salário",
  "Outros",
] as const;

export function parseMoneyInput(value: string): number {
  const cleaned = value.trim().replace(/^r\$\s*/i, "");
  if (!cleaned || !/^\d[\d.,]*$/.test(cleaned)) return Number.NaN;
  const normalized = cleaned.includes(",")
    ? cleaned.replace(/\./g, "").replace(",", ".")
    : cleaned.replace(/\.(?=\d{3}(?:\D|$))/g, "");
  return /^\d+(?:\.\d+)?$/.test(normalized) ? Number(normalized) : Number.NaN;
}

export function formatMoney(value: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

export function formatDate(value: string): string {
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1);
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short" }).format(date);
}

export function monthLabel(): string {
  return new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(new Date());
}
