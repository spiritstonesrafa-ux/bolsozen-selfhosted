import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/lib/local-date.ts", "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function("exports", "module", output)(exports, { exports });

const cases = [
  ["2026-08-14T00:30:00Z", "2026-08-13"],
  ["2026-08-13T02:30:00Z", "2026-08-12"],
  ["2026-08-13T15:00:00Z", "2026-08-13"],
  ["2026-09-01T00:30:00Z", "2026-08-31"],
  ["2027-01-01T01:00:00Z", "2026-12-31"],
];
for (const [input, expected] of cases) {
  assert.equal(exports.getLocalDateString(new Date(input)), expected);
}
assert.deepEqual(exports.localMonthRange(new Date("2026-09-01T00:30:00Z")), {
  start: "2026-08-01",
  end: "2026-08-31",
});
assert.equal(exports.shiftCivilDate("2026-08-13", -1), "2026-08-12");
assert.equal(exports.shiftCivilDate("2026-08-13", 1), "2026-08-14");
assert.equal(
  exports.getLocalDateString(new Date("2026-08-14T00:30:00Z"), "Invalid/Timezone"),
  "2026-08-13",
);
console.log("local date smoke tests passed (8 cases)");
