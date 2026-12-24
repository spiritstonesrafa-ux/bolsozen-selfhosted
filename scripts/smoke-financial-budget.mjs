import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/lib/financial-budget-engine.server.ts", "utf8");
const categoryPrelude = `const FINANCIAL_CATEGORIES = [
  "Mercado",
  "Transporte",
  "Moradia",
  "Alimenta\u00e7\u00e3o",
  "Sa\u00fade",
  "Lazer",
  "Educa\u00e7\u00e3o",
  "Assinaturas",
  "Sal\u00e1rio",
  "Outros",
];`;
const normalizeFinancialCategory = (value) => {
  const key = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  if (["comida", "food", "lanche", "almoco", "jantar", "restaurante"].includes(key))
    return "Alimenta\u00e7\u00e3o";
  return (
    FINANCIAL_CATEGORIES.find(
      (category) =>
        category
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase() === key,
    ) ?? "Outros"
  );
};
const pure =
  categoryPrelude +
  `const normalizeFinancialCategory = (value) => { const key = value.normalize(\"NFD\").replace(/[\\u0300-\\u036f]/g, \"\").toLowerCase().trim(); if ([\"comida\", \"food\", \"lanche\", \"almoco\", \"jantar\", \"restaurante\"].includes(key)) return \"Alimenta\\u00e7\\u00e3o\"; return FINANCIAL_CATEGORIES.find((category) => category.normalize(\"NFD\").replace(/[\\u0300-\\u036f]/g, \"\").toLowerCase() === key) ?? \"Outros\"; };` +
  source.slice(
    source.indexOf("export const EXPENSE_BUDGET_CATEGORIES"),
    source.indexOf("export async function setCategoryBudget"),
  );
const output = ts.transpileModule(pure.replace(/import[^;]+;\s*/g, ""), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
new Function("module", "exports", output)(module, module.exports);
const {
  calculateBudgetProgress,
  mostCommittedProgress,
  normalizeBudgetPeriod,
  EXPENSE_BUDGET_CATEGORIES,
} = module.exports;
const budget = (category, limitAmount) => ({
  id: category,
  category,
  limitAmount,
  periodStart: "2026-08-01",
  createdAt: "",
  updatedAt: "",
});
assert.equal(calculateBudgetProgress(budget("Alimenta\u00e7\u00e3o", 600), 300).remaining, 300);
assert.equal(calculateBudgetProgress(budget("Alimenta\u00e7\u00e3o", 600), 300).percentageUsed, 50);
assert.equal(
  calculateBudgetProgress(budget("Alimenta\u00e7\u00e3o", 600), 480).status,
  "attention",
);
assert.equal(
  calculateBudgetProgress(budget("Alimenta\u00e7\u00e3o", 600), 599).status,
  "attention",
);
assert.equal(calculateBudgetProgress(budget("Mercado", 600), 599.99).status, "attention");
assert.equal(calculateBudgetProgress(budget("Mercado", 600), 600.01).status, "exceeded");
assert.equal(calculateBudgetProgress(budget("Alimenta\u00e7\u00e3o", 600), 600).status, "reached");
assert.equal(calculateBudgetProgress(budget("Alimenta\u00e7\u00e3o", 600), 660).remaining, -60);
assert.ok(
  Math.abs(
    calculateBudgetProgress(budget("Alimenta\\u00e7\\u00e3o", 600), 660).percentageUsed - 110,
  ) < 0.000001,
);
assert.equal(
  mostCommittedProgress([
    calculateBudgetProgress(budget("Alimenta\u00e7\u00e3o", 1000), 500),
    calculateBudgetProgress(budget("Transporte", 400), 350),
  ])?.budget.category,
  "Transporte",
);
assert.equal(
  mostCommittedProgress([
    calculateBudgetProgress(budget("Transporte", 400), 200),
    calculateBudgetProgress(budget("Mercado", 500), 250),
  ])?.budget.category,
  "Mercado",
);
assert.equal(normalizeBudgetPeriod("2026-08-12"), "2026-08-01");
assert.equal(normalizeBudgetPeriod("2026-08-31"), "2026-08-01");
assert.equal(module.exports.EXPENSE_BUDGET_CATEGORIES.includes("Sal\u00e1rio"), false);
assert.equal(module.exports.EXPENSE_BUDGET_CATEGORIES.includes("Alimenta\u00e7\u00e3o"), true);
console.log("financial budget smoke tests passed");
