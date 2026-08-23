import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs
  .readFileSync("src/lib/financial-projection-engine.server.ts", "utf8")
  .replace(/^import[\s\S]*?;\r?\n/gm, "");
const prelude = `
const DEFAULT_APP_TIMEZONE = "America/Sao_Paulo";
function getLocalDateString(now = new Date()) { const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now); const value = (type) => Number(parts.find((part) => part.type === type).value); return value("year") + "-" + String(value("month")).padStart(2, "0") + "-" + String(value("day")).padStart(2, "0"); }
function shiftCivilDate(date, days) { const [year, month, day] = date.split("-").map(Number); const shifted = new Date(Date.UTC(year, month - 1, day + days)); return shifted.getUTCFullYear() + "-" + String(shifted.getUTCMonth() + 1).padStart(2, "0") + "-" + String(shifted.getUTCDate()).padStart(2, "0"); }
function shiftCivilDateByMonths(date, months, dayOverride) { const [year, month, day] = date.split("-").map(Number); const target = new Date(Date.UTC(year, month - 1 + months, 1)); const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate(); return target.getUTCFullYear() + "-" + String(target.getUTCMonth() + 1).padStart(2, "0") + "-" + String(Math.min(dayOverride ?? day, last)).padStart(2, "0"); }
function localMonthRange(now = new Date()) { const start = getLocalDateString(now).slice(0, 8) + "01"; const [year, month] = start.split("-").map(Number); const last = new Date(Date.UTC(year, month, 0)).getUTCDate(); return { start, end: start.slice(0, 8) + String(last).padStart(2, "0") }; }
function advanceDate(iso, frequency, dueDay) { if (frequency === "weekly") return shiftCivilDate(iso, 7); const step = frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : 12; return shiftCivilDateByMonths(iso, step, dueDay ?? Number(iso.slice(8, 10))); }
const listCommitments = async () => [];
const getMonthlyFinancialSummary = async () => ({ balance: 0 });
`;
const output = ts.transpileModule(
  prelude + "\n" + source + "\nmodule.exports = { buildKnownProjection };",
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const module = { exports: {} };
new Function("module", "exports", output)(module, module.exports);
const { buildKnownProjection } = module.exports;

const row = (id, date, amount, extra = {}) => ({
  id,
  commitment_type: "recurring",
  transaction_kind: "expense",
  description: id,
  category: "Outros",
  amount,
  frequency: "monthly",
  due_day: null,
  installment_total: null,
  installment_current: null,
  installment_total_amount: null,
  first_charge_at: date,
  next_charge_at: date,
  last_charge_at: null,
  active: true,
  auto_generate: true,
  ...extra,
});
const now = new Date("2026-08-10T12:00:00Z");
const rows = [
  row("single", "2026-08-15", 100),
  row("outside7", "2026-08-20", 50),
  row("weekly", "2026-08-12", 50, { frequency: "weekly" }),
  row("next-month", "2026-09-05", 120),
  row("month-end", "2026-08-31", 80, { due_day: 31 }),
  row("quarterly", "2026-08-31", 90, { frequency: "quarterly", due_day: 31 }),
  row("yearly", "2026-12-31", 200, { frequency: "yearly", due_day: 31 }),
  row("installment", "2026-08-15", 210, {
    commitment_type: "installment",
    frequency: "monthly",
    due_day: 15,
    installment_current: 3,
    installment_total: 5,
  }),
  row("paused", "2026-08-15", 10, { auto_generate: false }),
  row("inactive", "2026-08-15", 10, { active: false }),
  row("income", "2026-08-15", 1000, { transaction_kind: "income" }),
  row("malformed", "not-a-date", 10),
];
const projection = buildKnownProjection(rows, 1800, { now });
assert.equal(projection.confidence, "KNOWN");
assert.equal(projection.includesOnlyKnownCommitments, true);
assert.equal(projection.next7Days.startDate, "2026-08-10");
assert.equal(projection.next7Days.endDate, "2026-08-16");
assert.equal(projection.next7Days.total, 360);
assert.equal(projection.next30Days.total, 850);
assert.equal(projection.remainingCurrentMonth.total, 680);
assert.equal(projection.nextMonth.total, 810);
assert.equal(projection.monthEndKnownProjection.knownRemainingExpenses, 680);
assert.equal(projection.monthEndKnownProjection.resultAfterKnownCommitments, 1120);
assert.equal(
  projection.next30Days.items.filter((item) => item.commitmentId === "weekly").length,
  4,
);
const installmentNumbers = [...projection.next30Days.items, ...projection.nextMonth.items]
  .filter((item) => item.commitmentId === "installment")
  .map((item) => item.installmentNumber);
assert.deepEqual(installmentNumbers, [3, 4]);
assert.equal(
  projection.nextMonth.items.some(
    (item) => item.commitmentId === "installment" && item.installmentNumber === 4,
  ),
  true,
);
assert.equal(
  projection.next30Days.items.some((item) => item.commitmentId === "paused"),
  false,
);
assert.equal(
  projection.next30Days.items.some((item) => item.commitmentId === "inactive"),
  false,
);
assert.equal(
  projection.next30Days.items.some((item) => item.commitmentId === "income"),
  false,
);
assert.equal(
  projection.next30Days.items.some((item) => item.commitmentId === "malformed"),
  false,
);
assert.equal(projection.diagnostics.skippedCommitments, 4);
assert.equal(
  projection.next30Days.items.every(
    (item, index, items) => index === 0 || items[index - 1].date <= item.date,
  ),
  true,
);

const negative = buildKnownProjection([row("expensive", "2026-08-15", 850)], 500, { now });
assert.equal(negative.monthEndKnownProjection.resultAfterKnownCommitments, -350);
const monthEnd = buildKnownProjection([row("february", "2026-02-28", 100, { due_day: 31 })], 0, {
  now: new Date("2026-01-10T12:00:00Z"),
});
assert.equal(monthEnd.nextMonth.items[0].date, "2026-02-28");
const utcRollover = buildKnownProjection([row("rollover", "2026-08-31", 100)], 0, {
  now: new Date("2026-09-01T00:30:00Z"),
});
assert.equal(utcRollover.currentDate, "2026-08-31");
assert.equal(utcRollover.next7Days.total, 100);
const yearRollover = buildKnownProjection([row("new-year", "2026-12-31", 100)], 0, {
  now: new Date("2027-01-01T01:00:00Z"),
});
assert.equal(yearRollover.currentDate, "2026-12-31");
assert.equal(yearRollover.remainingCurrentMonth.total, 100);

const boundaryProjection = buildKnownProjection(
  [
    row("next7-boundary-in", "2026-08-16", 10),
    row("next7-boundary-out", "2026-08-17", 20),
    row("next30-boundary-in", "2026-09-08", 30),
    row("next30-boundary-out", "2026-09-09", 40),
  ],
  0,
  { now },
);
assert.equal(
  boundaryProjection.next7Days.items.some((item) => item.commitmentId === "next7-boundary-in"),
  true,
);
assert.equal(
  boundaryProjection.next7Days.items.some((item) => item.commitmentId === "next7-boundary-out"),
  false,
);
assert.equal(
  boundaryProjection.next30Days.items.some((item) => item.commitmentId === "next30-boundary-in"),
  true,
);
assert.equal(
  boundaryProjection.next30Days.items.some((item) => item.commitmentId === "next30-boundary-out"),
  false,
);

const materializationToday = buildKnownProjection(
  [
    row("today-not-materialized", "2026-08-13", 75),
    row("today-already-materialized", "2026-09-13", 90),
  ],
  0,
  { now: new Date("2026-08-13T12:00:00Z") },
);
assert.equal(
  materializationToday.remainingCurrentMonth.items.some(
    (item) => item.commitmentId === "today-not-materialized" && item.date === "2026-08-13",
  ),
  true,
);
assert.equal(
  materializationToday.remainingCurrentMonth.items.some(
    (item) => item.commitmentId === "today-already-materialized" && item.date === "2026-08-13",
  ),
  false,
);

const emptyProjection = buildKnownProjection([], 1234, { now });
assert.equal(emptyProjection.next7Days.total, 0);
assert.equal(emptyProjection.next30Days.total, 0);
assert.equal(emptyProjection.remainingCurrentMonth.total, 0);
assert.equal(emptyProjection.nextMonth.total, 0);
console.log("financial projection smoke tests passed (35 cases)");
