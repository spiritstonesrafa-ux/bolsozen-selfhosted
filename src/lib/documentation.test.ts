import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";
it("documenta as verificações disponíveis e a migração atual sem congelar contagens", () => {
  const readme = readFileSync("README.md", "utf8");
  const quality = readme
    .split("## Qualidade e homologação")[1]
    ?.split("## Executando localmente")[0];
  expect(quality).toBeTruthy();
  expect(quality).not.toMatch(/\b\d+ (?:testes|cenários|grupos|scripts|avisos)\b/iu);
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  for (const name of ["test", "typecheck", "lint", "test:e2e"]) {
    expect(pkg.scripts[name]).toBeTruthy();
    expect(quality).toContain(name === "test" ? "npm test" : "npm run " + name);
  }
  const migrations = readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
  expect(readme).toContain(migrations.at(-1)!);
  expect(readme).toContain("node tests/postgres/financial-integrity.mjs");
  expect(readme).toContain("Restaurar backup");
});
