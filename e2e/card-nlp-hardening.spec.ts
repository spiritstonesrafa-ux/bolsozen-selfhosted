import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(180_000);
test.describe.configure({ mode: "serial" });

type Auth = { accessToken: string; userId: string };
type Row = { id: string; [key: string]: unknown };

let auth: Auth;
const baseline = new Map<string, Set<string>>();
const created = new Map<string, Set<string>>();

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
  if (!response.ok) throw new Error(`E2E REST failed: ${response.status} ${await response.text()}`);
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

function newIds(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

function remember(table: string, idsToRemember: string[]) {
  const set = created.get(table)!;
  for (const id of idsToRemember) set.add(id);
}

async function observeTransaction(before: Set<string>, amount: number): Promise<Row> {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const after = await ids("transactions");
    const delta = newIds(before, after);
    remember("transactions", delta);
    if (delta.length === 1) {
      const transaction = (
        await rows(
          "transactions",
          "id,amount,kind,payment_method,card_id,commitment_id,description,occurred_at,billing_closing_date,billing_due_date",
        )
      ).find((row) => row.id === delta[0]);
      expect(transaction).toBeTruthy();
      expect(Number(transaction!.amount)).toBeCloseTo(amount, 2);
      return transaction!;
    }
    if (delta.length > 1) throw new Error("More than one transaction was created for one phrase");
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`No transaction created for expected amount ${amount}`);
}

async function send(page: Parameters<typeof sendChatMessage>[0], phrase: string) {
  return sendChatMessage(page, phrase);
}

async function direct(page: Parameters<typeof sendChatMessage>[0], phrase: string, amount: number) {
  const before = await ids("transactions");
  const reply = await send(page, phrase);
  expect(reply).not.toMatch(/não consegui|não entendi|qual foi o valor/i);
  const transaction = await observeTransaction(before, amount);
  expect(transaction).toMatchObject({ kind: "expense", payment_method: "credit_card" });
  expect(transaction.commitment_id).toBeNull();
  return transaction;
}

async function installment(
  page: Parameters<typeof sendChatMessage>[0],
  phrase: string,
  firstAmount: number,
  totalInstallments: number,
) {
  const beforeTransactions = await ids("transactions");
  const beforeCommitments = await ids("commitments");
  const reply = await send(page, phrase);
  expect(reply).toMatch(/parcelamento|parcela/i);
  const transaction = await observeTransaction(beforeTransactions, firstAmount);
  expect(transaction.commitment_id).toEqual(expect.any(String));
  const commitmentDelta = newIds(beforeCommitments, await ids("commitments"));
  remember("commitments", commitmentDelta);
  expect(commitmentDelta).toHaveLength(1);
  const commitment = (
    await rows(
      "commitments",
      "id,installment_total,installment_current,installment_total_amount,amount",
    )
  ).find((row) => row.id === transaction.commitment_id);
  expect(commitment).toBeTruthy();
  expect(commitment).toMatchObject({
    installment_total: totalInstallments,
    installment_current: 2,
  });
  expect(Number(commitment!.installment_total_amount)).toBeGreaterThan(0);
  return { transaction, commitment: commitment! };
}

test.beforeAll(async () => {
  auth = await authenticate();
  const tables = ["transactions", "commitments", "card_settlements", "chat_messages"];
  const values = await Promise.all(tables.map((table) => ids(table)));
  for (const [index, table] of tables.entries()) {
    baseline.set(table, values[index]!);
    created.set(table, new Set());
  }
});

test("natural expense verbs and installment phrasing work in the real account", async ({
  page,
}) => {
  await page.goto("/");
  await login(page);

  await direct(page, "Passei 180 reais de gasolina no XP", 180);
  await direct(page, "Gastei 89,90 no mercado no Nubank", 89.9);
  await direct(page, "Abasteci 150 reais no XP", 150);
  await installment(page, "Passei um tênis de 320 reais em 4x no Nubank", 80, 4);
  await direct(page, "No XP eu gastei 240 reais no mercado", 240);
  await direct(page, "Passei 65 reais na farmácia no Nubank", 65);
  await direct(page, "Ontem gastei 110 reais no mercado no XP", 110);
  await installment(page, "Passei uma compra de 600 reais em 6 vezes no Nubank", 100, 6);
});

test.afterAll(async () => {
  const tables = ["card_settlements", "transactions", "commitments", "chat_messages"];
  for (const table of tables) {
    const current = await ids(table);
    for (const id of newIds(baseline.get(table)!, current)) created.get(table)!.add(id);
    for (const id of created.get(table)!) {
      await rest(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
    }
  }
  for (const table of tables) expect(await ids(table)).toEqual(baseline.get(table));
});
