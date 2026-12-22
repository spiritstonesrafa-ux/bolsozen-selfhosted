import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs
  .readFileSync("src/lib/financial-recurring-engine.server.ts", "utf8")
  .replace(/^import[\s\S]*?;\s*/gm, "");
const prelude = `const advanceDate=(d)=>d; const listCommitments=()=>[]; const nextDueFromDay=(day)=>String(day); const updateCommitment=()=>({}); const monthlyEquivalent=(row)=>{ const amount=Number(row.amount); if(row.frequency==='weekly') return amount*4.33; if(row.frequency==='quarterly') return amount/3; if(row.frequency==='yearly') return amount/12; return amount; };`;
const output = ts.transpileModule(
  prelude +
    source +
    "\nmodule.exports={recurringMonthlyTotal,recurringAnnualTotal,mostExpensiveRecurring,recurringDisplay,normalizeRecurringReference};",
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const module = { exports: {} };
new Function("module", "exports", output)(module, module.exports);
const {
  recurringMonthlyTotal,
  recurringAnnualTotal,
  mostExpensiveRecurring,
  recurringDisplay,
  normalizeRecurringReference,
} = module.exports;
const rows = [
  {
    amount: 45,
    frequency: "monthly",
    transaction_kind: "expense",
    active: true,
    auto_generate: true,
    description: "Netflix",
    due_day: 5,
  },
  {
    amount: 90,
    frequency: "monthly",
    transaction_kind: "expense",
    active: true,
    auto_generate: false,
    description: "Academia",
    due_day: 15,
  },
  {
    amount: 130,
    frequency: "monthly",
    transaction_kind: "expense",
    active: true,
    auto_generate: true,
    description: "Internet",
    due_day: 10,
  },
];
assert.equal(recurringMonthlyTotal(rows), 175);
assert.equal(recurringAnnualTotal(rows), 2100);
assert.equal(mostExpensiveRecurring(rows)?.description, "Internet");
assert.match(recurringDisplay(rows[1]), /Academia.*pausada/);
assert.equal(normalizeRecurringReference(" F\u00c9RIAS "), "ferias");
console.log("financial recurring smoke tests passed");
