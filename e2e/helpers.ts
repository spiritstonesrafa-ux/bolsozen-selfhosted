import { expect, type Page } from "@playwright/test";
import { recordZenPhrase } from "./zen-phrase-log";

export const CHAT_TIMEOUT_MS = 30_000;

export async function login(page: Page): Promise<void> {
  const email = process.env.E2E_TEST_EMAIL;
  const password = process.env.E2E_TEST_PASSWORD;
  if (!email || !password) throw new Error("Credenciais E2E ausentes.");

  await page.goto("/auth?mode=signin");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/dashboard$/, { timeout: CHAT_TIMEOUT_MS });
}

export async function sendChatMessage(page: Page, text: string): Promise<string> {
  if (!page.url().endsWith("/chat")) await page.goto("/chat");
  const input = page.getByLabel("Mensagem para o Zen");
  await expect(input).toBeVisible();
  const answers = page.getByLabel("Resposta do Zen");
  const beforeAnswers = await answers.allTextContents();

  await input.fill(text);
  const chatResponse = page.waitForResponse(
    (response) => response.url().includes("/api/chat") && response.request().method() === "POST",
    { timeout: CHAT_TIMEOUT_MS },
  );
  await page.getByLabel("Submit").click();
  const response = await chatResponse;
  console.info(`[CHAT_HTTP] status=${response.status()}`);
  await expect
    .poll(
      async () => {
        const current = await answers.allTextContents();
        return current.length > beforeAnswers.length || current.at(-1) !== beforeAnswers.at(-1);
      },
      { timeout: CHAT_TIMEOUT_MS },
    )
    .toBeTruthy();
  const currentAnswers = await answers.allTextContents();
  const latest = answers.nth(Math.max(0, currentAnswers.length - 1));
  await expect(latest).not.toHaveText(/^\s*$/, { timeout: CHAT_TIMEOUT_MS });
  recordZenPhrase(text);
  return (await latest.innerText()).trim();
}

export async function openAgenda(page: Page): Promise<void> {
  await page.goto("/agenda");
  await expect(page.getByRole("heading", { name: /agenda financeira/i })).toBeVisible();
}

export async function openHistory(page: Page): Promise<void> {
  await page.goto("/historico");
  await expect(page.getByLabel("Buscar no histórico")).toBeVisible();
}

type OwnedE2ERows = Record<string, string[]>;

export type DashboardBudgetSnapshot = {
  id: string;
  limit_amount: number;
};

export type DashboardScenarioOwnership = OwnedE2ERows & {
  category_budget_snapshots?: DashboardBudgetSnapshot[];
  baseline_current_income?: number;
  baseline_current_expenses?: number;
  baseline_current_category_expenses?: Record<string, number>;
};

type E2EAuth = {
  url: string;
  key: string;
  accessToken: string;
  userId: string;
};

async function authenticateE2E(): Promise<E2EAuth> {
  const url =
    process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  const email = process.env.E2E_TEST_EMAIL;
  const password = process.env.E2E_TEST_PASSWORD;
  if (!url || !key || !email || !password) throw new Error("Credenciais E2E ausentes.");
  const authResponse = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!authResponse.ok)
    throw new Error(`Falha de autenticacao E2E (status=${authResponse.status}).`);
  const auth = (await authResponse.json()) as { access_token?: string; user?: { id?: string } };
  if (!auth.access_token || !auth.user?.id) throw new Error("Sessao E2E invalida.");
  return { url, key, accessToken: auth.access_token, userId: auth.user.id };
}

async function insertOwnedRows(
  table: string,
  rows: Array<Record<string, unknown>>,
): Promise<string[]> {
  const auth = await authenticateE2E();
  const response = await fetch(`${auth.url}/rest/v1/${table}?select=id`, {
    method: "POST",
    headers: {
      apikey: auth.key,
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(rows.map((row) => ({ ...row, user_id: auth.userId }))),
  });
  if (!response.ok) throw new Error(`Falha ao semear ${table} (status=${response.status}).`);
  return ((await response.json()) as Array<{ id: string }>).map((row) => row.id);
}

async function updateOwnedRow(
  table: string,
  id: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  const auth = await authenticateE2E();
  const response = await fetch(`${auth.url}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      apikey: auth.key,
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(patch),
  });
  return response.ok;
}

export async function snapshotE2ERowIds(tables: readonly string[]): Promise<OwnedE2ERows> {
  const auth = await authenticateE2E();
  const result: OwnedE2ERows = {};
  for (const table of tables) {
    const response = await fetch(`${auth.url}/rest/v1/${table}?select=id`, {
      headers: { apikey: auth.key, Authorization: `Bearer ${auth.accessToken}` },
    });
    if (!response.ok) throw new Error(`Falha no snapshot de ${table} (${response.status}).`);
    result[table] = ((await response.json()) as Array<{ id: string }>).map((row) => row.id);
  }
  return result;
}

export async function readE2ERows<T>(table: string, select: string): Promise<T[]> {
  const auth = await authenticateE2E();
  const response = await fetch(
    `${auth.url}/rest/v1/${table}?select=${encodeURIComponent(select)}`,
    { headers: { apikey: auth.key, Authorization: `Bearer ${auth.accessToken}` } },
  );
  if (!response.ok) throw new Error(`Falha na leitura de ${table} (${response.status}).`);
  return (await response.json()) as T[];
}

export async function deleteOwnedE2ERows(rows: OwnedE2ERows): Promise<void> {
  const auth = await authenticateE2E();
  for (const table of [
    "card_settlements",
    "transactions",
    "commitments",
    "goals",
    "chat_messages",
    "category_budgets",
    "notification_preferences",
  ]) {
    for (const id of rows[table] ?? []) {
      const response = await fetch(`${auth.url}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: {
          apikey: auth.key,
          Authorization: `Bearer ${auth.accessToken}`,
          Prefer: "return=minimal",
        },
      });
      if (!response.ok) throw new Error(`Falha ao remover ID próprio de ${table}.`);
    }
  }
}

export async function restoreDashboardBudgetSnapshots(
  snapshots: DashboardBudgetSnapshot[] = [],
): Promise<void> {
  const auth = await authenticateE2E();
  for (const snapshot of snapshots) {
    const response = await fetch(
      `${auth.url}/rest/v1/category_budgets?id=eq.${encodeURIComponent(snapshot.id)}`,
      {
        method: "PATCH",
        headers: {
          apikey: auth.key,
          Authorization: `Bearer ${auth.accessToken}`,
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        },
        body: JSON.stringify({ limit_amount: snapshot.limit_amount }),
      },
    );
    if (!response.ok) throw new Error("Falha ao restaurar snapshot próprio de category_budgets.");
  }
}

export async function ownedRowsSince(
  baseline: OwnedE2ERows,
  tables: readonly string[],
): Promise<OwnedE2ERows> {
  const current = await snapshotE2ERowIds(tables);
  return Object.fromEntries(
    tables.map((table) => {
      const previous = new Set(baseline[table] ?? []);
      return [table, (current[table] ?? []).filter((id) => !previous.has(id))];
    }),
  );
}

export async function seedAnalyticsScenario(): Promise<OwnedE2ERows> {
  const rows = [
    {
      kind: "income",
      amount: 5000,
      category: "Sal\u00e1rio",
      description: "Analytics salario julho",
      occurred_at: "2026-07-05",
    },
    {
      kind: "expense",
      amount: 600,
      category: "Alimenta\u00e7\u00e3o",
      description: "Analytics alimentacao julho",
      occurred_at: "2026-07-06",
    },
    {
      kind: "expense",
      amount: 300,
      category: "Transporte",
      description: "Analytics transporte julho",
      occurred_at: "2026-07-07",
    },
    {
      kind: "expense",
      amount: 100,
      category: "Lazer",
      description: "Analytics lazer julho",
      occurred_at: "2026-07-08",
    },
    {
      kind: "income",
      amount: 4500,
      category: "Sal\u00e1rio",
      description: "Analytics salario junho",
      occurred_at: "2026-06-05",
    },
    {
      kind: "expense",
      amount: 800,
      category: "Alimenta\u00e7\u00e3o",
      description: "Analytics despesa junho",
      occurred_at: "2026-06-06",
    },
  ];
  return { transactions: await insertOwnedRows("transactions", rows) };
}

export async function seedDashboardScenario(): Promise<DashboardScenarioOwnership> {
  const now = new Date();
  const date = (monthOffset: number, day: number) => {
    const value = new Date(now.getFullYear(), now.getMonth() + monthOffset, day);
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  };
  const periodStart = date(0, 1);
  const transactions = [
    {
      kind: "income",
      amount: 5000,
      category: "Sal\u00e1rio",
      description: "Dashboard salario",
      occurred_at: date(0, 2),
    },
    {
      kind: "expense",
      amount: 600,
      category: "Alimenta\u00e7\u00e3o",
      description: "Dashboard alimentacao",
      occurred_at: date(0, 3),
    },
    {
      kind: "expense",
      amount: 300,
      category: "Transporte",
      description: "Dashboard transporte",
      occurred_at: date(0, 4),
    },
    {
      kind: "expense",
      amount: 100,
      category: "Lazer",
      description: "Dashboard lazer",
      occurred_at: date(0, 5),
    },
    {
      kind: "income",
      amount: 4000,
      category: "Sal\u00e1rio",
      description: "Dashboard salario anterior",
      occurred_at: date(-1, 2),
    },
    {
      kind: "expense",
      amount: 400,
      category: "Alimenta\u00e7\u00e3o",
      description: "Dashboard gasto anterior",
      occurred_at: date(-1, 3),
    },
  ];
  const budgets = [
    { category: "Alimenta\u00e7\u00e3o", limit_amount: 1000 },
    { category: "Transporte", limit_amount: 360 },
    { category: "Lazer", limit_amount: 100 },
  ].map((row) => ({ ...row, period_start: periodStart }));
  const ownership: DashboardScenarioOwnership = { transactions: [], category_budgets: [] };
  const snapshots: DashboardBudgetSnapshot[] = [];
  try {
    const currentPeriod = periodStart.slice(0, 7);
    const baselineTransactions = await readE2ERows<{
      kind: string;
      amount: number;
      category: string;
      occurred_at: string;
    }>("transactions", "kind,amount,category,occurred_at");
    const baselineCurrent = baselineTransactions.filter((row) =>
      row.occurred_at.startsWith(currentPeriod),
    );
    ownership.baseline_current_income = baselineCurrent
      .filter((row) => row.kind === "income")
      .reduce((total, row) => total + Number(row.amount), 0);
    ownership.baseline_current_expenses = baselineCurrent
      .filter((row) => row.kind === "expense")
      .reduce((total, row) => total + Number(row.amount), 0);
    ownership.baseline_current_category_expenses = baselineCurrent
      .filter((row) => row.kind === "expense")
      .reduce<Record<string, number>>((totals, row) => {
        totals[row.category] = (totals[row.category] ?? 0) + Number(row.amount);
        return totals;
      }, {});
    ownership.transactions = await insertOwnedRows("transactions", transactions);
    const existingBudgets = await readE2ERows<{
      id: string;
      category: string;
      limit_amount: number;
      period_start: string;
    }>("category_budgets", "id,category,limit_amount,period_start");
    const existingByKey = new Map(
      existingBudgets.map((row) => [`${row.category}:${row.period_start}`, row]),
    );
    const missingBudgets = [];
    for (const budget of budgets) {
      const existing = existingByKey.get(`${budget.category}:${budget.period_start}`);
      if (existing) {
        snapshots.push({ id: existing.id, limit_amount: existing.limit_amount });
        const response = await updateOwnedRow("category_budgets", existing.id, {
          limit_amount: budget.limit_amount,
        });
        if (!response) throw new Error("Falha ao preparar budget existente do cenário Dashboard.");
      } else {
        missingBudgets.push(budget);
      }
    }
    ownership.category_budgets = await insertOwnedRows("category_budgets", missingBudgets);
    ownership.category_budget_snapshots = snapshots;
    return ownership;
  } catch (error) {
    await deleteOwnedE2ERows(ownership);
    await restoreDashboardBudgetSnapshots(snapshots);
    throw error;
  }
}
