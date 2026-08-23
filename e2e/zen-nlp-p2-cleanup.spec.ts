import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(180_000);

type Row = { id: string; [key: string]: unknown };
let token = "";
const phrases: string[] = [];
const baseline = new Map<string, Set<string>>();

function env() {
  return {
    url: process.env.E2E_SUPABASE_URL!,
    key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
  };
}

async function rest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { url, key } = env();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error(`E2E REST failed: ${response.status}`);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

async function ids(table: string): Promise<Set<string>> {
  const rows = await rest<Row[]>(`${table}?select=id`);
  return new Set(rows.map((row) => row.id));
}

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

async function waitDelta(table: string, before: Set<string>): Promise<string[]> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const created = delta(before, await ids(table));
    if (created.length) return created;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Timed out waiting for ${table}`);
}

async function authenticate(): Promise<void> {
  const { url, key } = env();
  const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: process.env.E2E_TEST_EMAIL,
      password: process.env.E2E_TEST_PASSWORD,
    }),
  });
  if (!response.ok) throw new Error(`E2E auth failed: ${response.status}`);
  token = ((await response.json()) as { access_token: string }).access_token;
}

async function send(page: Parameters<typeof login>[0], text: string): Promise<string> {
  phrases.push(text);
  return sendChatMessage(page, text);
}

test.beforeAll(async () => {
  await authenticate();
  for (const table of ["category_budgets", "commitments", "chat_messages"])
    baseline.set(table, await ids(table));
});

test("natural budget and recurrence names", async ({ page }) => {
  await page.goto("/");
  await login(page);

  const budgetBefore = await ids("category_budgets");
  expect(await send(page, "Coloca 500 reais de orçamento para alimentação")).toMatch(
    /orçamento|alimentação|500|atualizei|defini/i,
  );
  const budgetIds = delta(budgetBefore, await ids("category_budgets"));
  expect(budgetIds.length).toBeLessThanOrEqual(1);

  const queryBefore = new Map<string, Set<string>>();
  for (const table of ["category_budgets", "commitments"]) queryBefore.set(table, await ids(table));
  expect(await send(page, "Quanto ainda posso gastar em alimentação?")).toMatch(
    /alimentação|gastar|orçamento|defini/i,
  );
  expect(delta(queryBefore.get("category_budgets")!, await ids("category_budgets"))).toHaveLength(
    0,
  );
  expect(delta(queryBefore.get("commitments")!, await ids("commitments"))).toHaveLength(0);

  const commitmentBefore = await ids("commitments");
  expect(
    await send(page, "Crie uma recorrência para assinatura ChatGPT 99 reais todo dia 5"),
  ).toMatch(/recorrência|99|5/i);
  const chatGptIds = await waitDelta("commitments", commitmentBefore);

  const secondBefore = await ids("commitments");
  expect(await send(page, "Todo dia 15 pago 59 da Claro Controle")).toMatch(/recorrência|59|15/i);
  const claroIds = await waitDelta("commitments", secondBefore);
  expect(claroIds).toHaveLength(1);

  const commitments = await rest<Row[]>(
    "commitments?select=id,description,amount,due_day,frequency,commitment_type&order=created_at.asc",
  );
  expect(commitments.find((row) => row.id === chatGptIds[0])).toMatchObject({
    description: "Assinatura ChatGPT",
    amount: 99,
    due_day: 5,
    frequency: "monthly",
    commitment_type: "recurring",
  });
  expect(commitments.find((row) => row.id === claroIds[0])).toMatchObject({
    description: "Claro Controle",
    amount: 59,
    due_day: 15,
    frequency: "monthly",
    commitment_type: "recurring",
  });

  const listBefore = new Map<string, Set<string>>();
  for (const table of ["category_budgets", "commitments"]) listBefore.set(table, await ids(table));
  expect(await send(page, "Quais são minhas recorrências?")).toMatch(
    /Assinatura ChatGPT|Claro Controle/i,
  );
  for (const table of ["category_budgets", "commitments"])
    expect(delta(listBefore.get(table)!, await ids(table))).toHaveLength(0);

  await page.goto("/agenda");
  await expect(page.locator("body")).toContainText(/Assinatura ChatGPT|Claro Controle/i);
  await expect(page.locator("body")).not.toContainText(/Crie recorrência para|Todo pago Claro/i);
});

test.afterAll(
  async () => {
    if (!token) return;
    for (const table of ["category_budgets", "commitments", "chat_messages"]) {
      const created = delta(baseline.get(table)!, await ids(table));
      if (created.length) await rest(`${table}?id=in.(${created.join(",")})`, { method: "DELETE" });
    }
    for (const table of ["category_budgets", "commitments", "chat_messages"])
      expect(await ids(table)).toEqual(baseline.get(table));
    console.info("[ZEN_NLP_P2_PHRASES]", JSON.stringify(phrases));
  },
  { timeout: 60_000 },
);
