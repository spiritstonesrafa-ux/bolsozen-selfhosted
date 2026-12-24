import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/lib/financial-analytics-engine.server.ts", "utf8");
const pureSource = source.slice(source.indexOf("export function financialResultFor"));
const helperSource =
  "const mostCommittedProgress = (progress) => [...progress].sort((a, b) => b.percentageUsed - a.percentageUsed || a.budget.category.localeCompare(b.budget.category))[0] ?? null;" +
  'const getLocalDateString = (now = new Date()) => { const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now); const value = (type) => parts.find((part) => part.type === type).value; return value("year") + "-" + value("month") + "-" + value("day"); };' +
  'const localMonthRange = (now = new Date()) => { const value = getLocalDateString(now); const [year, month] = value.split("-").map(Number); const last = new Date(Date.UTC(year, month, 0)).getUTCDate(); return { start: value.slice(0, 8) + "01", end: value.slice(0, 8) + String(last).padStart(2, "0") }; };' +
  'const civilDayDistance = (start, end) => { const parse = (value) => value.split("-").map(Number); const a = parse(start); const b = parse(end); return Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000); };';
const output = ts.transpileModule(
  helperSource +
    "\n" +
    pureSource +
    "\nmodule.exports = { financialResultFor, percentageChange, makeFinancialChange, calculateFinancialSummary, calculateCategoryBreakdown, topExpenseCategories, budgetHealthFromProgress, averageDailyExpense };",
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const module = { exports: {} };
new Function("module", "exports", output)(module, module.exports);
const {
  financialResultFor,
  percentageChange,
  makeFinancialChange,
  calculateFinancialSummary,
  calculateCategoryBreakdown,
  topExpenseCategories,
  budgetHealthFromProgress,
  averageDailyExpense,
} = module.exports;

const tx = (kind, amount, category = "Outros", id = category) => ({
  id,
  kind,
  amount,
  category,
  description: category,
  occurred_at: "2026-08-12",
});

const summary = calculateFinancialSummary([
  tx("income", 5000, "Salario", "income"),
  tx("expense", 600, "Alimentacao", "food"),
  tx("expense", 300, "Transporte", "transport"),
  tx("expense", 100, "Lazer", "leisure"),
]);
assert.equal(summary.incomeTotal, 5000);
assert.equal(summary.expenseTotal, 1000);
assert.equal(summary.balance, 4000);
assert.equal(summary.savingsRate, 80);
assert.equal(summary.financialResult, "surplus");
assert.equal(summary.transactionCount, 4);
assert.equal(calculateFinancialSummary([tx("expense", 500)]).savingsRate, null);
assert.equal(
  calculateFinancialSummary([tx("income", 1000), tx("expense", 1200)]).financialResult,
  "deficit",
);
assert.equal(financialResultFor(0), "balanced");

const summaryRows = [tx("expense", 600, "Alimentacao"), tx("expense", 400, "Transporte")];
const categories = calculateCategoryBreakdown(summaryRows);
assert.deepEqual(
  categories.map((item) => item.percentageOfExpenses),
  [60, 40],
);
assert.equal(topExpenseCategories(summaryRows, 1)[0].category, "Alimentacao");
assert.equal(calculateCategoryBreakdown([]).length, 0);
assert.equal(calculateCategoryBreakdown([tx("expense", 0, "Lazer")])[0].percentageOfExpenses, 0);

assert.deepEqual(makeFinancialChange(1200, 1000), {
  current: 1200,
  previous: 1000,
  absoluteChange: 200,
  percentageChange: 20,
  direction: "increase",
});
assert.equal(percentageChange(500, 0), null);
assert.equal(makeFinancialChange(800, 1000).direction, "decrease");
assert.equal(makeFinancialChange(1000, 1000).direction, "unchanged");

const budgetProgress = [
  {
    budget: {
      category: "Alimentacao",
    },
    percentageUsed: 60,
    status: "normal",
  },
  { budget: { category: "Transporte" }, percentageUsed: 87.5, status: "attention" },
  { budget: { category: "Lazer" }, percentageUsed: 125, status: "exceeded" },
];
const health = budgetHealthFromProgress(budgetProgress);
assert.deepEqual(health, {
  totalBudgets: 3,
  projectedOverruns: 0,
  normalCount: 1,
  attentionCount: 1,
  reachedCount: 0,
  exceededCount: 1,
  mostCommittedBudget: budgetProgress[2],
});

// São Paulo midnight is 03:00 UTC, regardless of the runner's local time zone.
const august = { start: "2026-08-01", end: "2026-08-31" };
const midnight = new Date("2026-08-12T00:00:00-03:00");
const beforeMidnight = new Date(midnight.getTime() - 1);
assert.equal(averageDailyExpense(1100, august, beforeMidnight), 100);
assert.equal(averageDailyExpense(1200, august, midnight), 100);
assert.equal(averageDailyExpense(3100, { start: "2026-07-01", end: "2026-07-31" }, midnight), 100);
assert.equal(averageDailyExpense(0, { start: "2026-09-01", end: "2026-09-30" }, midnight), null);

console.log("Financial analytics smoke: OK");
