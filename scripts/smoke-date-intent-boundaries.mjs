import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs
  .readFileSync("src/lib/date-intent-parser.server.ts", "utf8")
  .replace(/^import[\s\S]*?from\s+["']([^"']+)["'];\s*/gm, "");
const civilDateAsDate = () => new Date("2026-08-11T12:00:00Z");
const civilDayOfWeek = (date) => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
};
const sourceWithDateStubs = [
  "const normalizeFinancialDate = (value) => value",
  'const civilDateAsDate = () => new Date("2026-08-11T12:00:00Z");',
  'const civilDayOfWeek = (date) => { const [year, month, day] = date.split("-").map(Number); return new Date(Date.UTC(year, month - 1, day)).getUTCDay(); };',
  'const shiftCivilDate = (date, days) => { const [year, month, day] = date.split("-").map(Number); const shifted = new Date(Date.UTC(year, month - 1, day + days)); return shifted.toISOString().slice(0, 10); };',
  'const shiftCivilDateByMonths = (date, months, dayOverride) => { const [year, month, day] = date.split("-").map(Number); const target = new Date(Date.UTC(year, month - 1 + months, 1)); const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate(); const targetDay = Math.min(dayOverride ?? day, lastDay); return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`; };',
  source,
].join("\n");
const output = ts.transpileModule(sourceWithDateStubs, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
const shiftCivilDate = (date, days) => {
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
};
const shiftCivilDateByMonths = (date, months, dayOverride) => {
  const [year, month, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const targetDay = Math.min(dayOverride ?? day, lastDay);
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`;
};
new Function("exports", "module", "require", output)(exports, { exports }, (name) =>
  name.includes("financial-validation")
    ? { normalizeFinancialDate: (value) => value }
    : {
        shiftCivilDate,
        shiftCivilDateByMonths,
        civilDateAsDate: () => new Date("2026-08-11T12:00:00Z"),
        civilDayOfWeek: () => 1,
      },
);

const { parseNaturalDate } = exports;
const cases = [
  ["julho de 2026", "2026-07-01", "2026-07-31"],
  ["fevereiro de 2026", "2026-02-01", "2026-02-28"],
  ["fevereiro de 2028", "2028-02-01", "2028-02-29"],
  ["abril de 2026", "2026-04-01", "2026-04-30"],
  ["dezembro de 2026", "2026-12-01", "2026-12-31"],
  ["janeiro de 2027", "2027-01-01", "2027-01-31"],
  ["Julho de 2026", "2026-07-01", "2026-07-31"],
  ["JULHO DE 2026", "2026-07-01", "2026-07-31"],
  ["julho", "2026-07-01", "2026-07-31"],
];
for (const [text, start, end] of cases) {
  assert.deepEqual(parseNaturalDate(text).period, { start, end, label: text });
}
for (const [text, start, end] of [
  ["este mes", "2026-08-01", "2026-08-31"],
  ["mes passado", "2026-07-01", "2026-07-31"],
  ["mes que vem", "2026-09-01", "2026-09-30"],
]) {
  const period = parseNaturalDate(text).period;
  assert.equal(period.start, start);
  assert.equal(period.end, end);
}
console.log("date intent named-month boundary smoke tests passed (12 cases)");
