export type PaymentUiMode = "SPECIFIC_AMOUNT" | "REMAINING";

function cents(value: number): number {
  return Math.round(value * 100);
}

export function parseBrlAmount(value: string): number | null {
  const normalized = value
    .trim()
    .replace(/^R\$\s*/i, "")
    .replace(/\s/g, "");
  if (!normalized) return null;
  const canonical = normalized.includes(",")
    ? normalized.replace(/\./g, "").replace(",", ".")
    : normalized;
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(canonical)) return null;
  const amount = Number(canonical);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}

export function validateSpecificPayment(
  value: string,
  remaining: number,
): { valid: true; amount: number } | { valid: false; message: string } {
  const amount = parseBrlAmount(value);
  if (amount == null || amount <= 0) {
    return { valid: false, message: "Informe um valor maior que zero." };
  }
  if (cents(amount) > cents(remaining)) {
    return { valid: false, message: "O valor não pode ultrapassar o saldo restante da fatura." };
  }
  return { valid: true, amount };
}
