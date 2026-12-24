import { parseBrlAmount } from "./brl";
// Match a whole token so that a prefix such as "R$ 1" cannot win over "R$ 1 234".
const MONEY_TOKEN =
  /(?<![\w.,/])(?:r\$\s*)?(\d+(?:(?:[.,]|[ \u00a0\u202f]+)\d+)*)(?:\s*(k|mil|milh(?:ão|ao|ões|oes))\b)?(?:\s*(rea(?:l|is)|conto[s]?|pila[s]?|rs?)\b)?/giu;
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
const foreignCurrency =
  /(?:[€£¥₹₽₿]|(?<!r)\$|\b(?:usd|eur|gbp|jpy|cad|aud|ars|chf|cny|mxn|inr|d[oó]lar(?:es)?|euros?|libras?\s+esterlinas?|ienes?|pesos?|francos?|yuans?)\b)/iu;

export function mentionsForeignMoney(text: string) {
  return /\d/.test(text) && foreignCurrency.test(text);
}

// A spoken fraction must belong to a whole BRL amount, never to a product count
// or an alternative price. Leave unsupported expressions intact for validation.
function combineCents(text: string) {
  return text.replace(
    /(?<![\w.,])((?:r\$\s*)?)(\d+(?:\.\d{3})*)(\s+rea(?:l|is))?\s+e\s+(\d{1,2}|[\p{L}]+)(?:\s+e\s+([\p{L}]+))?(\s+centavos?)?(?![\p{L}\d]|\s+(?:rea(?:l|is)|mil|e|ou)\b)/giu,
    (
      token,
      prefix: string,
      whole: string,
      currency: string | undefined,
      word: string,
      unit?: string,
      centsLabel?: string,
    ) => {
      if (!centsLabel && ((!prefix && !currency) || /^\d/.test(word))) return token;
      const first = /^\d+$/.test(word) ? Number(word) : smallNumbers[word.toLowerCase()];
      const last = unit ? smallNumbers[unit.toLowerCase()] : 0;
      if (
        typeof first !== "number" ||
        typeof last !== "number" ||
        last > 9 ||
        (unit && (first < 20 || first % 10))
      )
        return token;
      const cents = first + last;
      if (!centsLabel && cents < 10) return token;
      return "R$ " + whole + "," + String(cents).padStart(2, "0");
    },
  );
}

function combineThousands(text: string) {
  return text.replace(
    /(?<![\w.,])(\d{1,3})\s+mil\s+e\s+([\p{L}]+)(?:\s+e\s+([\p{L}]+))?(?![\p{L}]|\s+e\s+|\s+centavos?\b)/giu,
    (token, thousands: string, first: string, second?: string) => {
      const a = smallNumbers[first.toLowerCase()];
      const b = second ? smallNumbers[second.toLowerCase()] : 0;
      if (typeof a !== "number" || typeof b !== "number" || b > 9 || (b && (a < 20 || a % 10)))
        return token;
      return String(Number(thousands) * 1000 + a + b);
    },
  );
}

export function normalizeFinancialText(text: string): string {
  return combineCents(combineThousands(text)).replace(
    MONEY_TOKEN,
    (token, digits: string, unit?: string, currency?: string) => {
      const value = scaledValue(digits, unit);
      if (value === null) return token;
      // Preserve exact confirmation phrases (including trailing cents).
      if (!unit && !/\s|\.\d{3}/.test(digits) && (!currency || /^rea(?:l|is)$/i.test(currency)))
        return token;
      const prefix = /^r\$/i.test(token) ? "R$ " : "";
      const suffix = currency ? " reais" : "";
      return prefix + String(value).replace(".", ",") + suffix;
    },
  );
}

export function parseFinancialAmount(raw: string): number {
  return (
    parseBrlAmount(normalizeFinancialText(raw.trim()).replace(/\s*(?:rea(?:l|is)|rs?)$/i, "")) ??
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
  if (mentionsForeignMoney(text)) return true;
  text = combineCents(combineThousands(text));
  for (const match of text.matchAll(
    /\d(?:\s+rea(?:l|is))?\s+(?:ou|e)\s+(?:r\$\s*)?([\p{L}]+)|([\p{L}]+)(?:\s+rea(?:l|is))?\s+ou\s+(?:r\$\s*)?\d/giu,
  )) {
    const word = (match[1] ?? match[2]!).toLowerCase();
    if (
      Object.hasOwn(smallNumbers, word) ||
      /^(?:cem|cento|mil|meio|quinhentos|\w+[cz]entos)$/.test(word)
    )
      return true;
  }
  if (
    /\b(?:mil|milh(?:ão|ao|ões|oes))\s+(?:e\s+)?(?:\d|mil\b|meio\b|(?:[a-z]+zentos|[a-z]+centos|quinhentos)\b|cem\b)/iu.test(
      text,
    ) ||
    /\d\s*(?:mil|k|milh(?:ão|ao|ões|oes))\s+e\s+\p{L}+/iu.test(text) ||
    /\d.*\bcentavos?\b/iu.test(text) ||
    (/\b(?:comprei|paguei|pagamos)\b/i.test(text) &&
      /\d.*\bcada\b(?!\s+(?:m[eê]s|semana|dia)\b)/iu.test(text))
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

function isQuantity(before: string, tail: string) {
  if (
    /^\s*(?:kg|quilos?|quilogramas?|g|gramas?|mg|ml|l|litros?|metros?|cm|unidades?|item|itens|produtos?|peças?|caixas?|pacotes?|d[uú]zias?)\b/iu.test(
      tail,
    )
  )
    return true;
  // "Comprei 3 livros" gives a count. "Comprei 30 no Pix" gives a price.
  return (
    /\b(?:comprei|compramos|adquiri|levei|pedi|paguei|pagamos)\b/iu.test(before) &&
    !/\b(?:custou|gastei|deu|valor de|total de|vezes de|parcelas de|ou)\s*$/iu.test(before) &&
    !/\d\s*x\s*(?:de\s*)?$/iu.test(before) &&
    /^\s+(?!(?:no|na|em|de|do|da|por|para|pra|via|com|pelo|pela|pix|hoje|ontem|anteontem|amanhã|e|ou|a|à|às|dia|h[aá]|foi|parcelad[oa])(?=\s|[.!?,]|$))\p{L}/iu.test(
      tail,
    )
  );
}

export type NumberRole = "money" | "date" | "quantity" | "installments" | "model" | "unknown";
function classifyNumber(text: string, match: RegExpMatchArray): NumberRole {
  const token = match[0],
    at = match.index!,
    tail = text.slice(at + token.length);
  if (/^r\$/i.test(token) || match[3]) return "money";
  if (
    isPartOfDate(text, at, token.length) ||
    isDayOfMonth(text, at) ||
    /^\s+(?:de\s+(?:janeiro|fevereiro|março|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)|do\s+m[eê]s)\b/iu.test(
      tail,
    ) ||
    /\b(?:de\s+)?(?:janeiro|fevereiro|março|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+(?:de\s+)?$/i.test(
      text.slice(0, at),
    ) ||
    /^\s*(?:dias?|semanas?|m[eê]s(?:es)?|anos?)\b/i.test(tail)
  )
    return "date";
  if (isInstallmentCount(text, at, token.length)) return "installments";
  if (isQuantity(text.slice(0, at), tail)) return "quantity";
  if (/^\p{L}/u.test(tail)) return "unknown";
  if (/\b(?:iphone|galaxy|windows|modelo)\s*$/i.test(text.slice(0, at))) return "model";
  return "money";
}
export function analyzeFinancialNumbers(text: string) {
  const amounts: number[] = [];
  const roles: NumberRole[] = [];
  if (hasInvalidMoney(text)) return { amounts, roles };
  const normalized = normalizeFinancialText(text);
  for (const match of normalized.matchAll(MONEY_TOKEN)) {
    const role = classifyNumber(normalized, match);
    roles.push(role);
    if (role === "money") amounts.push(parseBrlAmount(match[1]!)!);
  }
  return { amounts, roles };
}
export function extractFinancialAmounts(text: string): number[] {
  return analyzeFinancialNumbers(text).amounts;
}

export function extractFinancialAmount(text: string): number | undefined {
  const values = extractFinancialAmounts(text);
  return values.length === 1 ? values[0] : undefined;
}
