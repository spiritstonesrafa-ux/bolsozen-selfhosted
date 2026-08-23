import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs
  .readFileSync("src/lib/financial-projection-intent.server.ts", "utf8")
  .replace(/^import[\s\S]*?;\r?\n/gm, "");
const output = ts.transpileModule(
  'const getFinancialProjection = async () => { throw new Error("not called"); };\n' +
    source +
    "\nmodule.exports = { classifyProjectionIntent };",
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const module = { exports: {} };
new Function("module", "exports", output)(module, module.exports);
const { classifyProjectionIntent } = module.exports;

const cases = [
  ["quanto tenho para pagar nos proximos 7 dias?", "query_projection_next_7_days"],
  ["quanto tenho comprometido nos proximos 30 dias?", "query_projection_next_30_days"],
  ["quanto ainda tenho para pagar ate o fim do mes?", "query_projection_remaining_month"],
  ["quais compromissos tenho no mes que vem?", "query_projection_next_month"],
  ["como fica meu mes depois das contas?", "query_projection_month_end_known"],
  ["quanto vou gastar este mes?", "query_projection_unsupported"],
  ["quanto gastei este mes?", null],
  ["qual meu orcamento?", null],
  ["quais sao minhas metas?", null],
  ["minhas contas de hoje", null],
  ["pause minha netflix", null],
  ["quanto tenho comprometido esta semana?", null],
];
for (const [text, expected] of cases) {
  assert.equal(classifyProjectionIntent(text), expected, text);
}
console.log(`financial projection intent smoke tests passed (${cases.length} cases)`);
