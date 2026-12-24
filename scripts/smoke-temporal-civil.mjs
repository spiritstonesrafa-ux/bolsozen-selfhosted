import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

function load(source, prelude = "") {
  const output = ts.transpileModule(prelude + "\n" + source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", output)(module, module.exports);
  return module.exports;
}

const local = load(fs.readFileSync("src/lib/local-date.ts", "utf8"));
assert.equal(local.getLocalDateString(new Date("2026-08-14T00:30:00Z")), "2026-08-13");
assert.equal(local.getLocalDateString(new Date("2026-08-13T15:00:00Z")), "2026-08-13");
assert.equal(local.getLocalDateString(new Date("2026-09-01T00:30:00Z")), "2026-08-31");
assert.equal(local.getLocalDateString(new Date("2027-01-01T01:00:00Z")), "2026-12-31");
assert.equal(local.shiftCivilDate("2026-08-13", -1), "2026-08-12");
assert.equal(local.shiftCivilDate("2026-08-31", 1), "2026-09-01");
assert.equal(local.shiftCivilDate("2026-12-31", 1), "2027-01-01");
assert.equal(local.shiftCivilDateByMonths("2026-01-31", 1, 31), "2026-02-28");
assert.equal(local.shiftCivilDateByMonths("2026-02-28", 1, 31), "2026-03-31");
assert.equal(
  local.getLocalDateString(new Date("2026-08-14T00:30:00Z"), "Invalid/Timezone"),
  "2026-08-13",
);

const temporalPrelude = `
function iso(year, month, day) { return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0"); }
function shiftCivilDate(date, days) { const [year, month, day] = date.split("-").map(Number); const shifted = new Date(Date.UTC(year, month - 1, day + days)); return iso(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate()); }
function shiftCivilDateByMonths(date, months, dayOverride) { const [year, month, day] = date.split("-").map(Number); const target = new Date(Date.UTC(year, month - 1 + months, 1)); const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate(); return iso(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(dayOverride ?? day, last)); }
function civilDayOfWeek(date) { const [year, month, day] = date.split("-").map(Number); return new Date(Date.UTC(year, month - 1, day)).getUTCDay(); }
function civilDateAsDate() { return new Date("2026-08-13T12:00:00Z"); }
`;
const parserSource = fs
  .readFileSync("src/lib/date-intent-parser.server.ts", "utf8")
  .replace(/^[\\s\\S]*?const WEEKDAYS/, "const WEEKDAYS");
const parser = load(
  parserSource,
  temporalPrelude + "\nconst normalizeFinancialDate = (value) => value;",
);
const critical = new Date("2026-08-14T00:30:00Z");
const criticalCivil = new Date("2026-08-13T12:00:00Z");
assert.equal(parser.parseNaturalDate("hoje", criticalCivil).date, "2026-08-13");
assert.equal(parser.parseNaturalDate("ontem", criticalCivil).date, "2026-08-12");
assert.equal(parser.parseNaturalDate("amanhã", criticalCivil).date, "2026-08-14");
assert.deepEqual(parser.parseNaturalDate("este mês", criticalCivil).period, {
  start: "2026-08-01",
  end: "2026-08-31",
  label: "este mês",
});

const commitments = fs.readFileSync("src/lib/commitments.server.ts", "utf8");
assert.match(commitments, /shiftCivilDate\(iso, 7\)/);
assert.match(commitments, /shiftCivilDateByMonths\(iso, step, day\)/);
const analytics = fs.readFileSync("src/lib/financial-analytics-engine.server.ts", "utf8");
assert.match(analytics, /const endExclusiveISO = shiftCivilDate\(period\.end, 1\)/);
const chat = fs.readFileSync("src/lib/chat-tools.server.ts", "utf8");
assert.match(chat, /input\.occurred_at \?\? getLocalDateString\(\)/);
console.log("temporal civil smoke tests passed (18 cases)");
