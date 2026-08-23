import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const source = fs.readFileSync("src/lib/financial-delete-intent.server.ts", "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
const fakeRequire = (name) =>
  name.includes("financial-validation")
    ? {
        findFinancialCategoryInText: (value) =>
          /mercado|supermercado/i.test(value) ? "Mercado" : undefined,
      }
    : {};
new Function("require", "module", "exports", output)(fakeRequire, module, module.exports);
const { classifyDeleteText } = module.exports;
assert.equal(classifyDeleteText("Apague meu u\u00faltimo gasto"), "transaction");
assert.equal(classifyDeleteText("Exclua o mercado de 35 reais de ontem"), "transaction");
assert.equal(
  classifyDeleteText("Confirmo excluir o gasto de Mercado de 35 reais de ontem"),
  "transaction",
);
assert.equal(classifyDeleteText("sim"), "none");
assert.equal(classifyDeleteText("Cancelar Netflix"), "recurring");
assert.equal(classifyDeleteText("Confirmo cancelar Netflix"), "recurring");
assert.equal(classifyDeleteText("Pause Netflix"), "none");
assert.equal(classifyDeleteText("Reative Netflix"), "none");
assert.equal(classifyDeleteText("Netflix 25 todo m\u00eas no dia 8"), "none");
assert.equal(classifyDeleteText("Corrige o gasto de ontem"), "transaction");
assert.equal(classifyDeleteText("Conclua minha meta"), "goal");
console.log("financial delete intent smoke tests passed");
