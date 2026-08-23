export type CardCycleInputState = "NO_CONFIG" | "PARTIAL_CONFIG" | "COMPLETE_CONFIG";

export function parseCardCycleDay(value: string): number | null {
  const normalized = value.trim();
  if (!normalized) return null;
  if (!/^\d+$/.test(normalized)) throw new Error("Informe um dia inteiro entre 1 e 31.");
  const day = Number(normalized);
  if (day < 1 || day > 31) throw new Error("Informe um dia entre 1 e 31.");
  return day;
}

export function cardCycleInputState(
  closingDay: number | null,
  dueDay: number | null,
): CardCycleInputState {
  if (closingDay == null && dueDay == null) return "NO_CONFIG";
  if (closingDay == null || dueDay == null) return "PARTIAL_CONFIG";
  return "COMPLETE_CONFIG";
}
