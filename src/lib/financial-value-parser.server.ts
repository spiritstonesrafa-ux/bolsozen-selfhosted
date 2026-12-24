import { parseBrlAmount } from "./brl";
// Match a whole token so that a prefix such as "R$ 1" cannot win over "R$ 1 234".
const MONEY_TOKEN =
  /(?<![\w.,/])(?:r\$\s*)?(\d+(?:(?:[.,]|[ \u00a0\u202f]+)\d+)*)(?:\s*(k|mil|milh(?:ão|ao|ões|oes))\b)?(?:\s*(reais?|conto[s]?|pila[s]?|rs?)\b)?/giu;
function scaledValue(digits: string, unit?: string) {
  const parsed = parseBrlAmount(digits);
  if (parsed === null) return null;
  if (!unit) return parsed;
  const factor = /^(mil|k)$/i.test(unit) ? 1000 : 1000000;
  const scaled = Math.round(parsed * 100) * (factor / 100);
  return Number.isSafeInteger(scaled * 100) ? scaled : null;
}

// Only combine well-defined "2 mil e cinquenta" expressions. Ambiguous
// continuations stay intact so hasInvalidMoney can ask for clarification.
const smallNumbers: Record<string, number> = {
  um: 1,
  dois: 2,
  três: 3,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  quatorze: 14,
  catorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
};
function combineThousands(text: string) {
  return text.replace(
    /(?<![\w.,])(\d{1,3})\s+mil\s+e\s+([\p{L}]+)(?:\s+e\s+([\p{L}]+))?(?![\p{L}]|\s+e\s+|\s+centavos?\b)/giu,
    (token, thousands: string, first: string, second?: string) => {
      const a = smallNumbers[first.toLowerCase()];
      const b = second ? smallNumbers[second.toLowerCase()] : 0;
      if (!a || b === undefined || b > 9 || (b && (a < 20 || a % 10))) return token;
      return String(Number(thousands) * 1000 + a + b);
    },
  );
}

export function normalizeFinancialText(text: string): string {
  return combineThousands(text).replace(
    MONEY_TOKEN,
    (token, digits: string, unit?: string, currency?: string) => {
      const value = scaledValue(digits, unit);
      if (value === null) return token;
      // Preserve exact confirmation phrases (including trailing cents).
      if (!unit && !/\s|\.\d{3}/.test(digits) && (!currency || /^reais?$/i.test(currency)))
        return token;
      const prefix = /^r\$/i.test(token) ? "R$ " : "";
      const suffix = currency ? " reais" : "";
      return prefix + String(value).replace(".", ",") + suffix;
    },
  );
}

export function parseFinancialAmount(raw: string): number {
  return (
    parseBrlAmount(normalizeFinancialText(raw.trim()).replace(/\s*(?:reais?|rs?)$/i, "")) ??
    Number.NaN
  );
}

function isPartOfDate(text: string, index: number, length: number): boolean {
  const start = Math.max(0, index - 2);
  const end = Math.min(text.length, index + length + 2);
  return /\d[/-]\d/.test(text.slice(start, end));
}

function isDayOfMonth(text: string, index: number): boolean {
  return /(?:todo\s+(?:o\s+)?|no\s+)?dia\s*$/i.test(text.slice(0, index));
}

function isInstallmentCount(text: string, index: number, length: number): boolean {
  const before = text.slice(Math.max(0, index - 4), index);
  const after = text.slice(index + length, index + length + 10);
  return /(?:^|\s)x\s*$/i.test(before) || /^\s*(?:x|vezes|parcelas?)\b/i.test(after);
}

export function hasInvalidMoney(text: string): boolean {
  text = combineThousands(text);
  if (
    /\b(?:mil|milh(?:ão|ao|ões|oes))\s+(?:e\s+)?(?:\d|mil\b|meio\b|(?:[a-z]+zentos|[a-z]+centos|quinhentos)\b|cem\b)/iu.test(
      text,
    ) ||
    /\d\s*(?:mil|k|milh(?:ão|ao|ões|oes))\s+e\s+\p{L}+/iu.test(text) ||
    /\d.*\bcentavos?\b/iu.test(text)
  )
    return true;
  if (/\d[.,]\s*[.,]\d|\d[.,]\s+\d|\d\s+[.,]\d|(?:^|\s|r\$)[−-]\s*\d|r\$\s*[.,]\d/iu.test(text))
    return true;
  for (const match of text.matchAll(MONEY_TOKEN)) {
    const digits = match[1]!;
    if (/\s/.test(digits) && isDayOfMonth(text, match.index!)) return true;
    if (scaledValue(digits, match[2]) === null) return true;
    if (/^(?:r\$)/i.test(match[0]) && /^\p{L}/u.test(text.slice(match.index! + match[0].length)))
      return true;
  }
  return false;
}

export function extractFinancialAmounts(text: string): number[] {
  if (hasInvalidMoney(text)) return [];
  text = normalizeFinancialText(text);
  // Keep bare amounts even when another value explicitly mentions reais.
  const amounts: number[] = [];
  for (const match of text.matchAll(MONEY_TOKEN)) {
    const token = match[0],
      at = match.index!;
    const explicit = /^r\$/i.test(token) || !!match[3];
    const tail = text.slice(at + token.length);
    if (
      !explicit &&
      (isPartOfDate(text, at, token.length) ||
        isDayOfMonth(text, at) ||
        isInstallmentCount(text, at, token.length) ||
        /^\p{L}/u.test(tail) ||
        /^\s*dias?\b/i.test(tail) ||
        /\b(?:de\s+)?(?:janeiro|fevereiro|março|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+(?:de\s+)?$/i.test(
          text.slice(0, at),
        ))
    )
      continue;
    amounts.push(parseBrlAmount(match[1]!)!);
  }
  return amounts;
}

export function extractFinancialAmount(text: string): number | undefined {
  const values = extractFinancialAmounts(text);
  return values.length === 1 ? values[0] : undefined;
}
