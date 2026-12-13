import { normalizeFinancialDate } from "@/lib/financial-validation";
import {
  civilDateAsDate,
  civilDayOfWeek,
  shiftCivilDate,
  shiftCivilDateByMonths,
} from "@/lib/local-date";

export type NaturalDatePeriod = {
  start: string;
  end: string;
  label: string;
};

export type NaturalDateResult =
  | {
      kind: "none";
      safe: true;
      expression?: undefined;
      date?: undefined;
      period?: undefined;
      dayOfMonth?: undefined;
      confirmation?: undefined;
    }
  | {
      kind: "point";
      safe: true;
      expression: string;
      date: string;
      dayOfMonth?: number;
      confirmation: string;
    }
  | {
      kind: "period";
      safe: true;
      expression: string;
      period: NaturalDatePeriod;
      confirmation: string;
    }
  | {
      kind: "ambiguous";
      safe: false;
      expression: string;
      reason: string;
    };

const WEEKDAYS: Record<string, number> = {
  domingo: 0,
  segunda: 1,
  "segunda-feira": 1,
  terca: 2,
  "terca-feira": 2,
  quarta: 3,
  "quarta-feira": 3,
  quinta: 4,
  "quinta-feira": 4,
  sexta: 5,
  "sexta-feira": 5,
  sabado: 6,
};

const MONTHS: Record<string, number> = {
  janeiro: 1,
  fevereiro: 2,
  marco: 3,
  abril: 4,
  maio: 5,
  junho: 6,
  julho: 7,
  agosto: 8,
  setembro: 9,
  outubro: 10,
  novembro: 11,
  dezembro: 12,
};
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function dateFromParts(year: number, month: number, day: number): string | undefined {
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const normalized = shiftCivilDateByMonths(`${year}-${String(month).padStart(2, "0")}-01`, 0, day);
  return normalizeFinancialDate(normalized === date ? date : undefined);
}

function civilBaseDate(base: Date): string {
  return `${base.getUTCFullYear()}-${String(base.getUTCMonth() + 1).padStart(2, "0")}-${String(base.getUTCDate()).padStart(2, "0")}`;
}

function monthPeriod(base: Date, offset: number): NaturalDatePeriod {
  const baseISO = civilBaseDate(base);
  const start = shiftCivilDateByMonths(baseISO, offset, 1);
  const end = shiftCivilDate(shiftCivilDateByMonths(baseISO, offset + 1, 1), -1);
  return {
    start,
    end,
    label: offset === 0 ? "este mês" : offset < 0 ? "mês passado" : "mês que vem",
  };
}

function weekPeriod(base: Date, offset: number): NaturalDatePeriod {
  const baseISO = civilBaseDate(base);
  const mondayOffset = (civilDayOfWeek(baseISO) + 6) % 7;
  const start = shiftCivilDate(baseISO, -mondayOffset + offset * 7);
  const end = shiftCivilDate(start, 6);
  return {
    start,
    end,
    label: offset === 0 ? "esta semana" : offset < 0 ? "semana passada" : "semana que vem",
  };
}

function originalExpression(text: string, index: number, length: number): string {
  return text.slice(index, index + length).trim();
}

function pointResult(
  expression: string,
  date: string,
  confirmation: string,
  dayOfMonth?: number,
): NaturalDateResult {
  return {
    kind: "point",
    safe: true,
    expression,
    date,
    confirmation,
    ...(dayOfMonth !== undefined ? { dayOfMonth } : {}),
  };
}

export function parseNaturalDate(text: string, baseDate = civilDateAsDate()): NaturalDateResult {
  const folded = fold(text);
  const ambiguous = /\b(comeco|fim|outro dia|semana retrasada)\b/.exec(folded);
  if (ambiguous) {
    return {
      kind: "ambiguous",
      safe: false,
      expression: originalExpression(text, ambiguous.index, ambiguous[0].length),
      reason: "expressão de data não implementada ou vaga",
    };
  }

  const relative = /\b(hoje|ontem|amanha)\b/.exec(folded);
  if (relative) {
    const offset = relative[1] === "ontem" ? -1 : relative[1] === "amanha" ? 1 : 0;
    const expression = originalExpression(text, relative.index, relative[0].length);
    const label = relative[1] === "amanha" ? "amanhã" : relative[1];
    return pointResult(
      expression,
      shiftCivilDate(civilBaseDate(baseDate), offset),
      label === "hoje" ? "com data de hoje" : `com data de ${label}`,
    );
  }

  const numeric = /\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\b/.exec(folded);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    const year = numeric[3] ? Number(numeric[3]) : baseDate.getUTCFullYear();
    const date = dateFromParts(year, month, day);
    const expression = originalExpression(text, numeric.index, numeric[0].length);
    if (!date) {
      return { kind: "ambiguous", safe: false, expression, reason: "data inválida" };
    }
    return pointResult(expression, date, `com data de ${expression}`, day);
  }

  const dayOfMonth = /\b(?:no\s+)?dia\s+(\d{1,2})\b/.exec(folded);
  if (dayOfMonth) {
    const day = Number(dayOfMonth[1]);
    const expression = originalExpression(text, dayOfMonth.index, dayOfMonth[0].length);
    const date = dateFromParts(baseDate.getUTCFullYear(), baseDate.getUTCMonth() + 1, day);
    if (!date) {
      return { kind: "ambiguous", safe: false, expression, reason: "dia inexistente no mês atual" };
    }
    return pointResult(expression, date, `com data de ${expression}`, day);
  }

  const weekday =
    /\b(domingo|segunda(?:-feira)?|terca(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|sabado)\b/.exec(
      folded,
    );
  if (weekday) {
    const target = WEEKDAYS[weekday[1]!]!;
    const distance = (civilDayOfWeek(civilBaseDate(baseDate)) - target + 7) % 7;
    const date = shiftCivilDate(civilBaseDate(baseDate), -distance);
    const expression = originalExpression(text, weekday.index, weekday[0].length);
    return pointResult(expression, date, `com data de ${expression}`);
  }

  const namedMonth =
    /\b(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)(?:\s+de\s+(\d{4}))?\b/.exec(
      folded,
    );
  if (namedMonth) {
    const month = MONTHS[namedMonth[1]!]!;
    const year = namedMonth[2] ? Number(namedMonth[2]) : baseDate.getUTCFullYear();
    const expression = originalExpression(text, namedMonth.index, namedMonth[0].length);
    const start = dateFromParts(year, month, 1);
    const nextMonthStart = shiftCivilDateByMonths(
      `${year}-${String(month).padStart(2, "0")}-01`,
      1,
      1,
    );
    const end = shiftCivilDate(nextMonthStart, -1);
    if (!start || !end) {
      return { kind: "ambiguous", safe: false, expression, reason: "mes invalido" };
    }
    return {
      kind: "period",
      safe: true,
      expression,
      period: { start, end, label: expression },
      confirmation: `no periodo de ${expression}`,
    };
  }
  const periods: Array<{ pattern: RegExp; offset: number; type: "month" | "week" }> = [
    { pattern: /\b(?:este\s+mes|mes\s+atual)\b/, offset: 0, type: "month" },
    { pattern: /\bmes\s+passado\b/, offset: -1, type: "month" },
    { pattern: /\bmes\s+que\s+vem\b/, offset: 1, type: "month" },
    { pattern: /\besta\s+semana\b/, offset: 0, type: "week" },
    { pattern: /\bsemana\s+passada\b/, offset: -1, type: "week" },
    { pattern: /\bsemana\s+que\s+vem\b/, offset: 1, type: "week" },
  ];
  for (const item of periods) {
    const match = item.pattern.exec(folded);
    if (!match) continue;
    const expression = originalExpression(text, match.index, match[0].length);
    const period =
      item.type === "month"
        ? monthPeriod(baseDate, item.offset)
        : weekPeriod(baseDate, item.offset);
    return {
      kind: "period",
      safe: true,
      expression,
      period,
      confirmation: `no período de ${period.label}`,
    };
  }

  return { kind: "none", safe: true };
}
