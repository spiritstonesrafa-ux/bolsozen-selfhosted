import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs
  .readFileSync("src/lib/financial-goal-intent.server.ts", "utf8")
  .replace(/^import[\\s\\S]*?;\\s*/gm, "")
  .replace(/\nexport async function routeGoalIntent[\s\S]*$/, "")
  .concat(
    "\nexport { fold, referenceFromText, LIST_PATTERN, CONTRIBUTE_PATTERN, WITHDRAW_PATTERN, TARGET_PATTERN, COMPLETE_PATTERN, REMAINING_PATTERN, PROGRESS_PATTERN, DEADLINE_PATTERN };\n",
  );
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function("exports", "module", output)(exports, { exports });
const {
  fold,
  referenceFromText,
  LIST_PATTERN,
  CONTRIBUTE_PATTERN,
  WITHDRAW_PATTERN,
  TARGET_PATTERN,
  COMPLETE_PATTERN,
  REMAINING_PATTERN,
  PROGRESS_PATTERN,
  DEADLINE_PATTERN,
} = exports;

const cases = [
  ["Quais são minhas metas?", LIST_PATTERN, "list_goals"],
  ["Quanto falta para minha meta de férias?", REMAINING_PATTERN, "query_goal_remaining"],
  ["Quanto já juntei para férias?", PROGRESS_PATTERN, "query_goal_progress"],
  ["Adicione 200 reais na meta de férias", CONTRIBUTE_PATTERN, "contribute_goal"],
  ["Guardei 50 reais para férias", CONTRIBUTE_PATTERN, "contribute_goal"],
  ["Retire 50 da meta de férias", WITHDRAW_PATTERN, "withdraw_goal"],
  ["Mude a meta de férias para 1500", TARGET_PATTERN, "edit_goal_target"],
  ["Conclua minha meta de curso", COMPLETE_PATTERN, "complete_goal"],
  ["Quanto preciso guardar até dezembro?", DEADLINE_PATTERN, "unsupported_goal_deadline"],
];
for (const [text, pattern] of cases) assert.equal(pattern.test(fold(text)), true, text);
assert.equal(
  referenceFromText("Quanto falta para minha meta de férias em família?"),
  "férias em família",
);
assert.equal(referenceFromText("Crie uma meta de 1000 reais para férias"), "férias");
console.log(`${cases.length + 2} financial goal intent smoke tests passed`);
