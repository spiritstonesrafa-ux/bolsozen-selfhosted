export function parseFinancialAmount(raw: string): number {
  const normalized = raw.includes(",")
    ? raw.replace(/\./g, "").replace(",", ".")
    : raw.replace(/\.(?=\d{3}(?:\D|$))/g, "");
  return Number(normalized);
}

function parseAmount(raw: string): number {
  return parseFinancialAmount(raw);
}

function isPartOfDate(text: string, index: number, length: number): boolean {
  const start = Math.max(0, index - 1);
  const end = Math.min(text.length, index + length + 1);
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
  return [...text.matchAll(EXPLICIT_MONEY)].some(
    (match) =>
      !/^(?:\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)$/.test(match[1] ?? match[2]!),
  );
}

export function extractFinancialAmounts(text: string): number[] {
  if (hasInvalidMoney(text)) return [];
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
