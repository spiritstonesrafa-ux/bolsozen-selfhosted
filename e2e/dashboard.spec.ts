import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import {
  deleteOwnedE2ERows,
  login,
  restoreDashboardBudgetSnapshots,
  readE2ERows,
  seedDashboardScenario,
  type DashboardScenarioOwnership,
} from "./helpers";

test.skip(
  !hasE2ECredentials(),
  "Defina E2E_TEST_EMAIL e E2E_TEST_PASSWORD em .env.e2e.local para executar E2E autenticado.",
);
test.describe.configure({ mode: "serial" });

let owned: DashboardScenarioOwnership = {};

function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function percent(value: number): string {
  return `${value.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
}

test.beforeEach(() => {
  owned = {};
});

test.afterEach(async () => {
  await deleteOwnedE2ERows(owned);
  await restoreDashboardBudgetSnapshots(owned.category_budget_snapshots);
});

test("Dashboard exibe resumo, savings rate, comparação e categorias", async ({ page }) => {
  owned = await seedDashboardScenario();
  await login(page);

  const income = (owned.baseline_current_income ?? 0) + 5000;
  const expenses = (owned.baseline_current_expenses ?? 0) + 1000;
  const categoryExpenses = {
    ...(owned.baseline_current_category_expenses ?? {}),
    Alimentação: (owned.baseline_current_category_expenses?.Alimentação ?? 0) + 600,
    Transporte: (owned.baseline_current_category_expenses?.Transporte ?? 0) + 300,
    Lazer: (owned.baseline_current_category_expenses?.Lazer ?? 0) + 100,
  };
  const categoryTotal = Object.values(categoryExpenses).reduce((total, value) => total + value, 0);
  const savingsRate = ((income - expenses) / income) * 100;
  const foodPercentage = (categoryExpenses.Alimentação / categoryTotal) * 100;
  await expect(page.getByLabel("Resumo mensal")).toContainText(money(income - expenses));
  await expect(page.getByLabel("Resumo mensal")).toContainText(money(income));
  await expect(page.getByLabel("Resumo mensal")).toContainText(money(expenses));
  await expect(page.getByLabel("Resumo mensal")).toContainText(percent(savingsRate));
  await expect(page.getByLabel("Comparação mensal")).toContainText("Receitas");
  await expect(page.getByLabel("Comparação mensal")).toContainText("Despesas");
  await expect(page.getByLabel("Principais categorias de gastos")).toContainText("Alimentação");
  await expect(page.getByLabel("Principais categorias de gastos")).toContainText(
    percent(foodPercentage),
  );
});

test("Dashboard resume a saúde dos orçamentos e mantém o link de detalhes", async ({ page }) => {
  owned = await seedDashboardScenario();
  await login(page);

  const budgets = page.getByLabel("Resumo dos orçamentos");
  await expect(budgets).toContainText("Dentro");
  await expect(budgets).toContainText("Atenção");
  await expect(budgets).toContainText("Excedidos");
  await expect(budgets.getByRole("link", { name: /ver detalhes/i })).toHaveAttribute(
    "href",
    "/orcamentos",
  );
});

test("Dashboard apresenta empty state sem métricas falsas", async ({ page }) => {
  const baselineTransactions = await readE2ERows<{ id: string }>("transactions", "id");
  await login(page);

  if (baselineTransactions.length === 0) {
    await expect(page.getByText("Ainda não há movimentações neste mês.")).toBeVisible();
    await expect(page.getByRole("link", { name: /conversar com o zen/i })).toBeVisible();
    await expect(page.getByLabel("Principais categorias de gastos")).toHaveCount(0);
  } else {
    await expect(page.getByLabel("Resumo mensal")).toBeVisible();
  }
  await expect(page.locator("body")).not.toContainText("NaN");
  await expect(page.locator("body")).not.toContainText("Infinity");
});

test("Dashboard funciona em 390px sem overflow horizontal", async ({ page }) => {
  owned = await seedDashboardScenario();
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);

  await expect(page.getByLabel("Resumo mensal")).toBeVisible();
  await expect(page.getByRole("link", { name: "Orçamentos" })).toBeVisible();
  const dimensions = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(dimensions.width).toBeLessThanOrEqual(dimensions.viewport);
});
