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
  return { url: process.env.E2E_SUPABASE_URL!, key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY! };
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

async function waitForCommitment(before: Set<string>): Promise<string[]> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const created = delta(before, await ids("commitments"));
    if (created.length) return created;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error("Timed out waiting for recurrence");
}

async function send(page: Parameters<typeof login>[0], phrase: string): Promise<string> {
  phrases.push(phrase);
  return sendChatMessage(page, phrase);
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

test.beforeAll(async () => {
  await authenticate();
  for (const table of ["commitments", "chat_messages"]) baseline.set(table, await ids(table));
});

test("recurrence article cleanup", async ({ page }) => {
  await page.goto("/");
  await login(page);

  const before = await ids("commitments");
  expect(await send(page, "Todo dia 4 eu pago a assinatura do ChatGPT 99 reais")).toMatch(
    /recorrência|99|4/i,
  );
  const chatGpt = await waitForCommitment(before);

  const claroBefore = await ids("commitments");
  expect(await send(page, "Todo dia 15 eu pago a assinatura do Claro Controle 59 reais")).toMatch(
    /recorrência|59|15/i,
  );
  const claro = await waitForCommitment(claroBefore);

  const faculdadeBefore = await ids("commitments");
  expect(await send(page, "Todo dia 16 eu pago a faculdade 162 reais")).toMatch(
    /recorrência|162|16/i,
  );
  const faculdade = await waitForCommitment(faculdadeBefore);

  const rows = await rest<Row[]>(
    "commitments?select=id,description,amount,due_day,frequency,commitment_type&order=created_at.asc",
  );
  for (const [id, description, amount, day] of [
    [chatGpt[0]!, "ChatGPT", 99, 4],
    [claro[0]!, "Claro Controle", 59, 15],
    [faculdade[0]!, "Faculdade", 162, 16],
  ] as const) {
    expect(rows.find((row) => row.id === id)).toMatchObject({
      description,
      amount,
      due_day: day,
      frequency: "monthly",
      commitment_type: "recurring",
    });
  }

  const queryBefore = await ids("commitments");
  expect(await send(page, "Quais são minhas recorrências?")).toMatch(
    /ChatGPT|Claro Controle|Faculdade/i,
  );
  expect(delta(queryBefore, await ids("commitments"))).toHaveLength(0);

  await page.goto("/agenda");
  await expect(page.locator("body")).toContainText(/ChatGPT|Claro Controle|Faculdade/i);
  await expect(page.locator("body")).not.toContainText(/A ChatGPT|A Claro Controle|A faculdade/i);
});

test.afterAll(
  async () => {
    if (!token) return;
    for (const table of ["commitments", "chat_messages"]) {
      const created = delta(baseline.get(table)!, await ids(table));
      if (created.length) await rest(`${table}?id=in.(${created.join(",")})`, { method: "DELETE" });
    }
    for (const table of ["commitments", "chat_messages"])
      expect(await ids(table)).toEqual(baseline.get(table));
    console.info("[ZEN_NLP_ARTICLE_PHRASES]", JSON.stringify(phrases));
  },
  { timeout: 60_000 },
);
