import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/lib/financial-analytics-intent.server.ts", "utf8");
const pureSource = source.slice(0, source.indexOf("function currentPeriod"));
const output = ts.transpileModule(`${pureSource}\nmodule.exports = { classifyAnalyticsIntent };`, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
new Function("module", "exports", output)(module, module.exports);
const { classifyAnalyticsIntent } = module.exports;

const cases = [
  ["Como foi meu mes?", "monthly_close"],
  ["Como foi julho de 2026?", "monthly_close"],
  ["Minhas despesas aumentaram em relacao ao mes passado?", "expense_comparison"],
  ["Compare este mes com o mes passado", "monthly_comparison"],
  ["Minha receita aumentou?", "income_comparison"],
  ["Como meu saldo mudou?", "balance_comparison"],
  ["Quais minhas 3 maiores categorias de gasto?", "top_expense_categories"],
  ["Onde meu dinheiro mais pesou este mes?", "top_expense_categories"],
  ["Qual minha media de gastos por dia?", "average_daily_expense"],
  ["Quantos lancamentos fiz este mes?", "transaction_count"],
  ["Quanto gastei com alimentacao?", null],
  ["Qual foi minha maior despesa?", null],
  ["Qual orcamento esta mais comprometido?", null],
  ["Pause Netflix", null],
  ["Crie uma meta de 1000 para viagem", null],
  ["Como foi um mes desses?", null],
];

for (const [text, expected] of cases) {
  const actual = classifyAnalyticsIntent(text)?.intent ?? null;
  assert.equal(actual, expected, `${text}: esperado ${expected}, recebido ${actual}`);
}

console.log(`Analytics intent smoke: OK (${cases.length} casos)`);
