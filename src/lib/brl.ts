// Accept either a complete Brazilian amount or a plain decimal with a dot.
// Validate grouping before removing separators, including pasted nonbreaking spaces.
const amountPattern =
  /^(?:\d{1,3}(?:(?:\.\d{3})+|(?:[ \u00a0\u202f]\d{3})+)(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)$/;

export function parseBrlAmount(input: string): number | null {
  const digits = input.trim().replace(/^r\$\s*/i, "");
  if (!amountPattern.test(digits)) return null;
  const normalized = digits
    .replace(/\s/g, "")
    .replace(/\.(?=\d{3}(?:\D|$))/g, "")
    .replace(",", ".");
  const [whole, fraction = ""] = normalized.split(".");
  const cents = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents / 100 : null;
}
