import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(240_000);

type Auth = { accessToken: string; userId: string };
type Row = { id: string; [key: string]: unknown };

let auth: Auth;
const baseline = new Map<string, Set<string>>();

function config() {
  return { url: process.env.E2E_SUPABASE_URL!, key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY! };
}

async function rest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { url, key } = config();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error(`E2E REST failed: ${response.status}`);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

async function authenticate(): Promise<Auth> {
  const { url, key } = config();
  const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: process.env.E2E_TEST_EMAIL,
      password: process.env.E2E_TEST_PASSWORD,
    }),
  });
  if (!response.ok) throw new Error(`E2E auth failed: ${response.status}`);
  const data = (await response.json()) as { access_token: string; user: { id: string } };
  return { accessToken: data.access_token, userId: data.user.id };
}

async function ids(table: string): Promise<Set<string>> {
  const rows = await rest<Row[]>(`${table}?select=id`);
  return new Set(rows.map((row) => row.id));
}

async function rows(table: string, select: string): Promise<Row[]> {
  return rest<Row[]>(`${table}?select=${encodeURIComponent(select)}&order=created_at.asc`);
}

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

async function waitForDelta(table: string, before: Set<string>, expected: number) {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const created = delta(before, await ids(table));
    if (created.length === expected) return created;
    if (created.length > expected) throw new Error(`Unexpected ${table} delta: ${created.length}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for ${expected} ${table}`);
}

test.beforeAll(async () => {
  auth = await authenticate();
  for (const table of ["transactions", "commitments", "card_settlements", "chat_messages"])
    baseline.set(table, await ids(table));
});

test("recognizes salary amounts and completes installment card follow-up", async ({ page }) => {
  await page.goto("/");
  await login(page);

  for (const phrase of [
    "recebi meu salario de 2300",
    "recebi meu salario de 1750",
    "recebi 980 de salario",
  ]) {
    const before = await ids("transactions");
    const reply = await sendChatMessage(page, phrase);
    expect(reply).toMatch(/Registrei sua receita|R\$\s*(2\.300,00|1\.750,00|980,00)/i);
    const created = await waitForDelta("transactions", before, 1);
    const row = (await rows("transactions", "id,amount,kind,category,description")).find(
      (item) => item.id === created[0],
    );
    expect(row).toMatchObject({ kind: "income", category: "Salário" });
  }

  const pendingTransactions = await ids("transactions");
  const pendingCommitments = await ids("commitments");
  const clarification = await sendChatMessage(
    page,
    "comprei um videogame no cartão em 8 vezes de 360",
  );
  expect(clarification).toMatch(/qual cartão|cartões ativos|cartão/i);
  expect(await ids("transactions")).toEqual(pendingTransactions);
  expect(await ids("commitments")).toEqual(pendingCommitments);

  const installmentTransactions = await ids("transactions");
  const installmentCommitments = await ids("commitments");
  const completed = await sendChatMessage(page, "foi no cartão XP");
  expect(completed).toMatch(/parcelamento|8 parcelas|primeira parcela/i);
  const transactionIds = await waitForDelta("transactions", installmentTransactions, 1);
  const commitmentIds = await waitForDelta("commitments", installmentCommitments, 1);
  const transaction = (
    await rows(
      "transactions",
      "id,amount,kind,installment_number,installment_total,installment_total_amount,payment_method,card_id,commitment_id",
    )
  ).find((item) => item.id === transactionIds[0]);
  const commitment = (
    await rows(
      "commitments",
      "id,amount,installment_total,installment_total_amount,payment_method,card_id",
    )
  ).find((item) => item.id === commitmentIds[0]);
  expect(transaction).toMatchObject({
    amount: 360,
    kind: "expense",
    installment_number: 1,
    installment_total: 8,
    installment_total_amount: 2880,
    payment_method: "credit_card",
  });
  expect(commitment).toMatchObject({
    amount: 360,
    installment_total: 8,
    installment_total_amount: 2880,
    payment_method: "credit_card",
  });
});

test.afterAll(async () => {
  for (const table of ["card_settlements", "transactions", "commitments", "chat_messages"]) {
    const created = delta(baseline.get(table)!, await ids(table));
    for (const id of created)
      await rest(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  for (const table of ["transactions", "commitments", "card_settlements", "chat_messages"])
    expect(await ids(table)).toEqual(baseline.get(table));
});
