import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const sourcePath = path.resolve("src/lib/financial-budget-intent.server.ts");
const source = fs.readFileSync(sourcePath, "utf8");
const withoutImports =
  "const CATEGORY_HINT_PATTERN = /(?:alimenta|comida|mercado|transporte|moradia|saude|lazer|educa|assinatura|salario)/i;\n" +
  source.slice(source.indexOf("export type BudgetIntent"));
const transpiled = ts.transpileModule(
  withoutImports + "\nmodule.exports = { classifyBudgetIntent };\n",
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const module = { exports: {} };
new Function("module", "exports", transpiled)(module, module.exports);
const classifyBudgetIntent = module.exports.classifyBudgetIntent;

const cases = [
  ["Defina 600 reais para alimentação este mês", "set_budget"],
  ["Meu orçamento de transporte é 400", "set_budget"],
  ["Passe meu orçamento de alimentação para 700 reais", "update_budget"],
  ["Quanto ainda posso gastar com alimentação?", "query_budget_remaining"],
  ["Quanto já usei do orçamento de mercado?", "query_budget"],
  ["Quais são meus orçamentos?", "list_budgets"],
  ["Qual meu orçamento?", "list_budgets"],
  ["Me mostre meus orçamentos", "list_budgets"],
  ["Quanto defini de orçamento?", "list_budgets"],
  ["Quanto coloquei de orçamento?", "list_budgets"],
  ["Qual o orçamento de alimentação?", "query_budget_limit"],
  ["Quanto defini para alimentação?", "query_budget_limit"],
  ["Qual limite defini para alimentação?", "query_budget_limit"],
  ["Quanto coloquei para mercado?", "query_budget_limit"],
  ["Qual orçamento está mais comprometido?", "query_most_committed_budget"],
  ["Estourou algum orçamento?", "query_exceeded_budgets"],
  ["Estou perto de estourar algum orçamento?", "query_attention_budgets"],
  ["Defina 500 para comida", "set_budget"],
  ["Defina 500 para salário", "set_budget"],
  ["Quanto gastei com alimentação?", null],
  ["Quanto falta para minha meta?", null],
  ["Crie uma meta de 1000 para férias", null],
  ["Netflix 45 todo mês", null],
];

for (const [text, expected] of cases) {
  const actual = classifyBudgetIntent(text);
  if (actual !== expected) {
    throw new Error('Falha: "' + text + '" => esperado ' + expected + ", recebido " + actual);
  }
}

console.log("Budget intent smoke: OK (" + cases.length + " casos)");
