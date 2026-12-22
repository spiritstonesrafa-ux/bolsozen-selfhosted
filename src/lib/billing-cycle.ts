export type CardCycleDay = number | null | undefined;

export type CardCycleConfig = {
  closingDay: CardCycleDay;
  dueDay: CardCycleDay;
};

export type CardCycleConfigState = "NO_CONFIG" | "PARTIAL_CONFIG" | "COMPLETE_CONFIG";

export type BillingCycle = {
  closingDate: string;
  dueDate: string;
};

export type BillingSnapshot = BillingCycle;

function isMissing(value: CardCycleDay): boolean {
  return value === null || value === undefined;
}

function assertValidDay(
  value: CardCycleDay,
  label: string,
): asserts value is number | null | undefined {
  if (isMissing(value)) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 31) {
    throw new RangeError(`${label} deve ser um dia inteiro entre 1 e 31.`);
  }
}

export function classifyCardCycle(config: CardCycleConfig): CardCycleConfigState {
  assertValidDay(config.closingDay, "closingDay");
  assertValidDay(config.dueDay, "dueDay");
  const hasClosing = !isMissing(config.closingDay);
  const hasDue = !isMissing(config.dueDay);
  if (!hasClosing && !hasDue) return "NO_CONFIG";
  if (!hasClosing || !hasDue) return "PARTIAL_CONFIG";
  return "COMPLETE_CONFIG";
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function assertValidMonth(year: number, month: number): void {
  if (!Number.isInteger(year) || year < 1 || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError("Ano ou mês inválido.");
  }
}

export function resolveValidDay(year: number, month: number, configuredDay: number): number {
  assertValidMonth(year, month);
  if (!Number.isInteger(configuredDay) || configuredDay < 1 || configuredDay > 31) {
    throw new RangeError("O dia configurado deve ser um inteiro entre 1 e 31.");
  }
  return Math.min(configuredDay, daysInMonth(year, month));
}

function civilDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseCivilDate(value: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError("A data civil deve estar no formato YYYY-MM-DD.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  assertValidMonth(year, month);
  if (day < 1 || day > daysInMonth(year, month)) throw new RangeError("Data civil inválida.");
  return { year, month, day };
}

function addMonth(year: number, month: number): { year: number; month: number } {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

export function resolveBillingCycle(input: {
  purchaseDate: string;
  closingDay: CardCycleDay;
  dueDay: CardCycleDay;
}): BillingCycle | null {
  const state = classifyCardCycle({ closingDay: input.closingDay, dueDay: input.dueDay });
  if (state !== "COMPLETE_CONFIG") return null;

  const purchase = parseCivilDate(input.purchaseDate);
  const closingDay = input.closingDay as number;
  const dueDay = input.dueDay as number;
  const closingThisMonth = civilDate(
    purchase.year,
    purchase.month,
    resolveValidDay(purchase.year, purchase.month, closingDay),
  );

  const closingParts =
    input.purchaseDate <= closingThisMonth
      ? { year: purchase.year, month: purchase.month }
      : addMonth(purchase.year, purchase.month);
  const closingDate = civilDate(
    closingParts.year,
    closingParts.month,
    resolveValidDay(closingParts.year, closingParts.month, closingDay),
  );
  const dueParts =
    resolveValidDay(closingParts.year, closingParts.month, dueDay) >
    resolveValidDay(closingParts.year, closingParts.month, closingDay)
      ? closingParts
      : addMonth(closingParts.year, closingParts.month);
  const dueDate = civilDate(
    dueParts.year,
    dueParts.month,
    resolveValidDay(dueParts.year, dueParts.month, dueDay),
  );
  return { closingDate, dueDate };
}

export function buildBillingSnapshot(input: {
  occurredAt: string;
  paymentMethod: string | null | undefined;
  cardCycle: CardCycleConfig;
}): BillingSnapshot | null {
  if (input.paymentMethod !== "credit_card") return null;
  return resolveBillingCycle({
    purchaseDate: input.occurredAt,
    closingDay: input.cardCycle.closingDay,
    dueDay: input.cardCycle.dueDay,
  });
}
