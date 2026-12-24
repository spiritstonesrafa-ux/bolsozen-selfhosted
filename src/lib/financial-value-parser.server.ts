// Match a whole token so that a prefix such as "R$ 1" cannot win over "R$ 1 234".
const MONEY_TOKEN =
  /(?<![\w.,/])(?:r\$\s*)?(\d+(?:(?:[.,]|[ \u00a0\u202f]+)\d+)*)(?:\s*(mil|milh(?:ão|ao|ões|oes))\b)?(?:\s*(reais?|conto[s]?|pila[s]?|rs?)\b)?/giu;
const VALID_NUMBER =
  /^(?:\d{1,3}(?:(?:\.\d{3})+|(?:[ \u00a0\u202f]+\d{3})+)(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)$/;

export function normalizeFinancialText(text: string): string {
  return text.replace(MONEY_TOKEN, (token, digits: string, unit?: string, currency?: string) => {
    if (!VALID_NUMBER.test(digits)) return token;
    const prefix = /^r\$/i.test(token) ? "R$ " : "";
    const suffix = currency ? " reais" : "";
    const raw = digits.replace(/\s/g, "").replace(/\.(?=\d{3}(?:\D|$))/g, "");
    if (!unit) return prefix + raw + suffix;
    const multiplier = unit.toLowerCase() === "mil" ? 1000 : 1000000;
    const value = Math.round(Number(raw.replace(",", ".")) * multiplier);
    return Number.isSafeInteger(value) ? prefix + value + suffix : token;
  });
}

export function parseFinancialAmount(raw: string): number {
  raw = normalizeFinancialText(raw.trim()).replace(/^R\$\s*| reais$/g, "");
  const normalized = raw.includes(",")
    ? raw.replace(/\./g, "").replace(",", ".")
    : raw.replace(/\.(?=\d{3}(?:\D|$))/g, "");
  return Number(normalized);
}

function parseAmount(raw: string): number {
  return parseFinancialAmount(raw);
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

// Consume the full monetary token before interpreting decimal and thousands separators.
const EXPLICIT_MONEY = /r\$\s*(\d+(?:[.,]\d+)*)|(?<![\d.,])(\d+(?:[.,]\d+)*)\s*(?:reais?|rs?)\b/gi;
export function hasInvalidMoney(text: string): boolean {
  if (
    /\b(?:mil|milh(?:ão|ao|ões|oes))\s+(?:e\s+)?(?:\d|mil\b|meio\b|(?:[a-z]+zentos|[a-z]+centos|quinhentos)\b|cem\b)/iu.test(
      text,
    )
  )
    return true;
  if (/\d[.,]\s*[.,]\d|\d[.,]\s+\d|\d\s+[.,]\d/u.test(text)) return true;
  for (const match of text.matchAll(MONEY_TOKEN)) {
    if (/\s/.test(match[1]!) && isDayOfMonth(text, match.index!)) return true;
    if (!VALID_NUMBER.test(match[1]!)) return true;
    if (match[2] && !Number.isFinite(parseFinancialAmount(match[0]))) return true;
  }
  return false;
}

export function extractFinancialAmounts(text: string): number[] {
  if (hasInvalidMoney(text)) return [];
  text = normalizeFinancialText(text);
  const explicit = [...text.matchAll(EXPLICIT_MONEY)].map((match) =>
    parseAmount(match[1] ?? match[2]!),
  );
  if (explicit.length) return explicit;

  return [...text.matchAll(/\b\d+(?:[.,]\d{1,2})?\b/g)]
    .filter((match) => {
      const index = match.index!;
      return (
        !isPartOfDate(text, index, match[0].length) &&
        !isDayOfMonth(text, index) &&
        !isInstallmentCount(text, index, match[0].length)
      );
    })
    .map((match) => parseAmount(match[0]));
}

export function extractFinancialAmount(text: string): number | undefined {
  const values = extractFinancialAmounts(text);
  return values.length === 1 ? values[0] : undefined;
}
