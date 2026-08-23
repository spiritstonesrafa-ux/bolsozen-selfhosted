export const DEFAULT_APP_TIMEZONE = "America/Sao_Paulo";

export type CivilDateParts = { year: number; month: number; day: number };

function formatter(timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: DEFAULT_APP_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
}

export function getLocalDateParts(
  now: Date = new Date(),
  timeZone = DEFAULT_APP_TIMEZONE,
): CivilDateParts {
  const parts = formatter(timeZone).formatToParts(now);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value("year"), month: value("month"), day: value("day") };
}

export function getLocalDateString(
  now: Date = new Date(),
  timeZone = DEFAULT_APP_TIMEZONE,
): string {
  const { year, month, day } = getLocalDateParts(now, timeZone);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function shiftCivilDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year!, month! - 1, day! + days));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(
    shifted.getUTCDate(),
  ).padStart(2, "0")}`;
}

export function shiftCivilDateByMonths(date: string, months: number, dayOverride?: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(year!, month! - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const targetDay = Math.min(dayOverride ?? day!, lastDay);
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`;
}

export function civilDateWithDay(date: string, day: number): string {
  return shiftCivilDateByMonths(`${date.slice(0, 8)}01`, 0, day);
}

export function civilDayOfWeek(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay();
}
export function localMonthRange(
  now: Date = new Date(),
  timeZone = DEFAULT_APP_TIMEZONE,
): { start: string; end: string } {
  const { year, month } = getLocalDateParts(now, timeZone);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${year}-${String(month).padStart(2, "0")}-01`,
    end: `${year}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`,
  };
}

export function civilDayDistance(start: string, end: string): number {
  const [startYear, startMonth, startDay] = start.split("-").map(Number);
  const [endYear, endMonth, endDay] = end.split("-").map(Number);
  return Math.round(
    (Date.UTC(endYear!, endMonth! - 1, endDay!) -
      Date.UTC(startYear!, startMonth! - 1, startDay!)) /
      86_400_000,
  );
}

export function civilDateAsDate(now: Date = new Date(), timeZone = DEFAULT_APP_TIMEZONE): Date {
  const { year, month, day } = getLocalDateParts(now, timeZone);
  return new Date(Date.UTC(year, month - 1, day, 12));
}
