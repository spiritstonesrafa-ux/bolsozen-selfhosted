import { expect, test, type Page } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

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

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

function remember(table: string, values: string[]) {
  for (const value of values) created.get(table)!.add(value);
}

async function snapshot() {
  const tables = ["transactions", "commitments", "card_settlements"];
  const values = await Promise.all(tables.map((table) => ids(table)));
  return new Map(tables.map((table, index) => [table, values[index]!]));
}

async function noFinancialWrite(before: Map<string, Set<string>>) {
  for (const table of ["transactions", "commitments", "card_settlements"])
    expect(delta(before.get(table)!, await ids(table))).toHaveLength(0);
}

async function send(page: Page, phrase: string) {
  return sendChatMessage(page, phrase);
}

async function waitTransaction(before: Set<string>, amount: number): Promise<Row> {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const after = await ids("transactions");
    const createdIds = delta(before, after);
    remember("transactions", createdIds);
    if (createdIds.length === 1) {
      const row = (
        await rows(
          "transactions",
          "id,amount,kind,payment_method,commitment_id,card_id,billing_due_date",
        )
      ).find((item) => item.id === createdIds[0]);
      expect(row).toBeTruthy();
      expect(Number(row!.amount)).toBeCloseTo(amount, 2);
      return row!;
    }
    if (createdIds.length > 1) throw new Error("More than one transaction for one new intent");
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`No transaction created for ${amount}`);
}

async function projectedAmount(cardId: string, dueDate: string): Promise<number> {
  const result = await rest<Array<{ amount: number }>>(
    `transactions?select=amount&card_id=eq.${encodeURIComponent(cardId)}&billing_due_date=eq.${encodeURIComponent(dueDate)}&kind=eq.expense&payment_method=eq.credit_card`,
  );
  return result.reduce((total, row) => total + Number(row.amount), 0);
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

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await login(page);
});

test("fresh queries and writes supersede a stale unknown-card pending action", async ({ page }) => {
  const pending = await snapshot();
  const unknown = await send(page, "Comprei 100 reais no cartão Santander");
  expect(unknown).toMatch(/não encontrei|cartão|cadastrad/i);
  await noFinancialWrite(pending);

  const queryBefore = await snapshot();
  const query = await send(page, "Quanto vai vir minha fatura do Nubank?");
  expect(query).not.toMatch(/Registrei seu gasto de R\$ 100,00/i);
  await noFinancialWrite(queryBefore);
  expect(delta(baseline.get("transactions")!, await ids("transactions"))).toHaveLength(0);

  const freshBefore = await ids("transactions");
  await send(page, "Gastei 45 reais no Nubank");
  const fresh = await waitTransaction(freshBefore, 45);
  expect(fresh).toMatchObject({ kind: "expense", payment_method: "credit_card" });
  expect(delta(baseline.get("transactions")!, await ids("transactions"))).toHaveLength(1);
});

test("valid short card follow-up still resolves and cancellation clears pending", async ({
  page,
}) => {
  const before = await snapshot();
  const clarification = await send(page, "Comprei uma pizza de 68 reais no cartão");
  expect(clarification).toMatch(/qual cartão|Nubank|XP/i);
  await noFinancialWrite(before);
  await send(page, "Nubank");
  const pizza = await waitTransaction(before.get("transactions")!, 68);
  expect(pizza).toMatchObject({ kind: "expense", payment_method: "credit_card" });

  const cancellationBefore = await snapshot();
  const pendingCancel = await send(page, "Comprei 75 reais no cartão Santander");
  expect(pendingCancel).toMatch(/não encontrei|cartão|cadastrad/i);
  await send(page, "Esquece isso");
  await noFinancialWrite(cancellationBefore);
  const afterCancel = await ids("transactions");
  await send(page, "Nubank");
  expect(await ids("transactions")).toEqual(afterCancel);
});

test("query during card pending and settlement confirmation is write-safe", async ({ page }) => {
  const beforeCardQuery = await snapshot();
  const cardPending = await send(page, "Comprei um tênis de 280 reais no cartão");
  expect(cardPending).toMatch(/qual cartão|Nubank|XP/i);
  await send(page, "Quando vence o XP?");
  await noFinancialWrite(beforeCardQuery);

  const beforeDinner = await ids("transactions");
  await send(page, "Comprei um jantar de 36 reais no Nubank");
  const dinner = await waitTransaction(beforeDinner, 36);
  expect(dinner).toMatchObject({ kind: "expense", payment_method: "credit_card" });
  const projected = await projectedAmount(String(dinner.card_id), String(dinner.billing_due_date));
  expect(projected).toBeGreaterThanOrEqual(36);

  const beforeSettlement = await ids("card_settlements");
  const proposal = await send(page, "Paguei a fatura do Nubank");
  expect(proposal).toMatch(
    /(?:Quer registrar o pagamento integral|Registrar o pagamento do saldo restante)/i,
  );
  expect(delta(beforeSettlement, await ids("card_settlements"))).toHaveLength(0);

  const queryDuringConfirmation = await send(page, "Quanto está minha fatura do XP?");
  expect(queryDuringConfirmation).not.toMatch(/Registrei o pagamento integral/i);
  expect(delta(beforeSettlement, await ids("card_settlements"))).toHaveLength(0);

  const proposalAgain = await send(page, "Paguei a fatura do Nubank");
  expect(proposalAgain).toMatch(
    /(?:Quer registrar o pagamento integral|Registrar o pagamento do saldo restante)/i,
  );
  const confirmation = await send(page, "sim");
  expect(confirmation).toMatch(
    /(?:Registrei o pagamento integral|Pagamento registrado|Pagamento de .* registrado)/i,
  );
  const settlementDelta = delta(beforeSettlement, await ids("card_settlements"));
  remember("card_settlements", settlementDelta);
  expect(settlementDelta).toHaveLength(1);
  expect(
    Number(
      (await rows("card_settlements", "id,amount")).find((row) => row.id === settlementDelta[0])!
        .amount,
    ),
  ).toBeCloseTo(projected, 2);
});

test.afterAll(async () => {
  const tables = ["card_settlements", "transactions", "commitments", "chat_messages"];
  for (const table of tables) {
    remember(table, delta(baseline.get(table)!, await ids(table)));
    for (const id of created.get(table)!)
      await rest(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  for (const table of tables) expect(await ids(table)).toEqual(baseline.get(table));
});
