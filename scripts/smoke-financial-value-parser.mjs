import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/lib/financial-value-parser.server.ts", "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function("exports", "module", output)(exports, { exports });

const { extractFinancialAmounts, extractFinancialAmount } = exports;
const netflix = "Netflix 39 todo m\u00eas no dia 5";
const academia = "Academia 90 por m\u00eas dia 15";
assert.deepEqual(extractFinancialAmounts(netflix), [39]);
assert.equal(extractFinancialAmount(academia), 90);
assert.equal(extractFinancialAmount("Recebi 200 reais dia 05/08"), 200);
assert.deepEqual(extractFinancialAmounts("Comprei celular em 10x de 180"), [180]);
assert.equal(extractFinancialAmount("Gastei 30 reais ontem"), 30);

const recurringMarker =
  /\b(?:todo\s+(?:o\s+)?dia\s+\d{1,2}|todo\s+mes|cada\s+mes|mensal(?:mente)?|por\s+mes|semanal|toda\s+semana)\b/i;
const recurringDay = /\b(?:todo\s+(?:o\s+)?dia|(?:no\s+)?dia)\s+(\d{1,2})\b/i;
const fold = (value) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
assert.equal(recurringMarker.test(fold("Recebi 200 reais dia 05/08")), false);
assert.equal(recurringMarker.test(fold(netflix)), true);
assert.equal(recurringMarker.test(fold(academia)), true);
assert.equal(recurringDay.exec(fold(netflix))?.[1], "5");
console.log("financial value parser smoke tests passed");
const dateSource = fs
  .readFileSync("src/lib/date-intent-parser.server.ts", "utf8")
  .replace(/^import .*$/gm, "");
const dateOutput = ts.transpileModule(dateSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const dateExports = {};
const toISODate = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
new Function("exports", "module", "require", "toISODate", "normalizeFinancialDate", dateOutput)(
  dateExports,
  { exports: dateExports },
  (name) =>
    name.includes("finance.server") ? { toISODate } : { normalizeFinancialDate: (value) => value },
  toISODate,
  (value) => value,
);
const baseDate = new Date(2026, 7, 11);
const { parseNaturalDate } = dateExports;
assert.deepEqual(parseNaturalDate("Recebi 1500 reais de sal\u00e1rio no dia 5", baseDate), {
  kind: "point",
  safe: true,
  expression: "no dia 5",
  date: "2026-08-05",
  confirmation: "com data de no dia 5",
  dayOfMonth: 5,
});
assert.equal(parseNaturalDate("Recebi 200 reais dia 05/08", baseDate).date, "2026-08-05");
assert.equal(parseNaturalDate("Gastei 30 reais ontem no mercado", baseDate).date, "2026-08-10");
assert.equal(
  parseNaturalDate("Gastei 50 reais no come\u00e7o do m\u00eas", baseDate).kind,
  "ambiguous",
);
assert.deepEqual(parseNaturalDate("Gastei 50 reais com mercado em julho", baseDate).period, {
  start: "2026-07-01",
  end: "2026-07-31",
  label: "julho",
});
assert.deepEqual(
  parseNaturalDate("Gastei 50 reais com alimentacao em julho de 2026", baseDate).period,
  {
    start: "2026-07-01",
    end: "2026-07-31",
    label: "julho de 2026",
  },
);
console.log("natural date parser smoke tests passed");

const routerSource = fs
  .readFileSync("src/lib/financial-intent-router.server.ts", "utf8")
  .replace(/^import[\s\S]*?from\s+["'']([^"'']+)["''];\s*/gm, "")
  .concat(
    "\nexport { categoryFor, cleanDescription, queryCategoryCandidate, isFinancialQuery, editAmount, editDescription, editTerm, TRANSACTION_EDIT_WORDS };",
  );
const routerOutput = ts.transpileModule(routerSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const routerExports = {};
const zod = (await import("zod")).z;
new Function("exports", "module", "require", "z", "positiveAmountSchema", routerOutput)(
  routerExports,
  { exports: routerExports },
  (name) => ({ z: zod, positiveAmountSchema: zod.number() }),
  zod,
  zod.number(),
);
const {
  categoryFor,
  cleanDescription,
  queryCategoryCandidate,
  isFinancialQuery,
  editAmount,
  editDescription,
  editTerm,
  TRANSACTION_EDIT_WORDS,
} = routerExports;
assert.equal(categoryFor("Recebi 200 reais dia 05/08", true), "Outros");
assert.equal(categoryFor("Recebi 1500 reais de sal\u00e1rio", true), "Sal\u00e1rio");
assert.equal(cleanDescription("Academia 90 por m\u00eas dia 15", "x"), "Academia");
assert.equal(cleanDescription("Netflix 39 todo m\u00eas no dia 5", "x"), "Netflix");
assert.equal(cleanDescription("Internet 120 todo dia 10", "x"), "Internet");
const advancedQueries = [
  "Quanto gastei com mercado este mês?",
  "Quanto gastei com alimentação mês passado?",
  "Quanto gastei com mercado semana passada?",
  "Quanto recebi de salário este mês?",
  "Qual foi meu maior gasto este mês?",
  "Qual foi meu maior gasto mês passado?",
  "Em qual categoria eu mais gastei este mês?",
  "Quanto gastei por categoria este mês?",
  "Quanto gastei com mercado em julho?",
  "Quanto gastei com alimentação em julho de 2026?",
];
for (const query of advancedQueries) assert.equal(isFinancialQuery(fold(query)), true, query);
assert.equal(queryCategoryCandidate(fold("Quanto gastei com isso mês passado?")), "isso");
assert.equal(queryCategoryCandidate(fold("Quanto gastei com mercado este mês?")), "mercado");
assert.deepEqual(editAmount([22], fold("Corrige para 22 reais")), { next: 22 });
assert.deepEqual(editAmount([47, 42], fold("O mercado de ontem foi 47, não 42")), {
  next: 47,
  previous: 42,
});
assert.equal(TRANSACTION_EDIT_WORDS.test(fold("Troca meu último gasto para Alimentação")), true);
assert.equal(TRANSACTION_EDIT_WORDS.test(fold("Esse gasto foi ontem")), true);
assert.equal(editDescription("Muda a descrição para almoço"), "almoço");
assert.equal(editDescription("Esse gasto foi almoço com Ana"), "almoço com Ana");
assert.equal(editDescription("Esse gasto foi ontem"), undefined);
assert.equal(editTerm("Corrige meu gasto de farmácia de ontem"), "farmacia");
assert.equal(editTerm("O mercado de ontem foi 47, não 42", "Mercado"), undefined);
console.log("financial transaction edit text smoke tests passed");
console.log("financial router text smoke tests passed");
