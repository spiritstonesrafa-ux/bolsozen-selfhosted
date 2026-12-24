import { parseBrlAmount } from "./brl";
export { parseBrlAmount };
export type PaymentUiMode = "SPECIFIC_AMOUNT" | "REMAINING";

function cents(value: number): number {
  return Math.round(value * 100);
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
