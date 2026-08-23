import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs
  .readFileSync("src/lib/financial-goal-engine.server.ts", "utf8")
  .replace(/^import .*$/gm, "")
  .concat("\nexport { calculateGoalMetrics, compareGoalsByProgress, getGoalProgress };");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function("exports", "module", output)(exports, { exports });

const { calculateGoalMetrics, compareGoalsByProgress, getGoalProgress } = exports;
const goal = (
  title,
  target_amount,
  saved_amount,
  completed = false,
  created_at = "2026-01-01",
) => ({
  id: title,
  user_id: "test-user",
  title,
  target_amount,
  saved_amount,
  completed,
  created_at,
});

assert.deepEqual(calculateGoalMetrics(goal("Férias", 1000, 300)), {
  remaining: 700,
  progressPercent: 30,
});
assert.deepEqual(getGoalProgress(goal("Férias", 1000, 1200)), {
  remaining: 0,
  progressPercent: 120,
});
assert.equal(compareGoalsByProgress(goal("Férias", 1000, 300), goal("Curso", 500, 400)) > 0, true);
assert.equal(
  compareGoalsByProgress(goal("Curso", 500, 400), goal("Curso concluído", 500, 400, true)) < 0,
  true,
);
assert.equal(calculateGoalMetrics(goal("Inválida", 0, 100)).remaining, 0);
console.log("financial goal engine smoke tests passed");
