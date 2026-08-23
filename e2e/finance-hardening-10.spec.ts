import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(240_000);

type Auth = { accessToken: string };
type Row = { id: string; [key: string]: unknown };

let auth: Auth;
const baseline = new Map<string, Set<string>>();

function config() {
  return { url: process.env.E2E_SUPABASE_URL!, key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY! };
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
  const data = (await response.json()) as { access_token: string };
  return { accessToken: data.access_token };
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

async function waitForDelta(
  table: string,
  before: Set<string>,
  expected: number,
): Promise<string[]> {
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

test("covers recurring creation, merchant payment, payment clarification, and food category", async ({
  page,
}) => {
  await page.goto("/");
  await login(page);

  const recurringBefore = await ids("commitments");
  const recurringReply = await sendChatMessage(
    page,
    "Todo mês dia 4 eu pago 99 reais da assinatura do ChatGPT",
  );
  expect(recurringReply).toMatch(/recorr[eê]ncia|dia 4|cadastrad/i);
  const recurringIds = await waitForDelta("commitments", recurringBefore, 1);
  const recurring = (
    await rows("commitments", "id,amount,description,commitment_type,frequency,due_day")
  ).find((row) => row.id === recurringIds[0]);
  expect(recurring).toMatchObject({
    amount: 99,
    commitment_type: "recurring",
    frequency: "monthly",
    due_day: 4,
  });
  expect(String(recurring?.description)).toMatch(/chatgpt|assinatura/i);

  const followupBefore = await ids("commitments");
  const clarification = await sendChatMessage(
    page,
    "Crie uma recorrência para a assinatura da Netflix",
  );
  expect(clarification).toMatch(/valor|dia do m[eê]s/i);
  const completed = await sendChatMessage(page, "55 reais todo dia 10");
  expect(completed).toMatch(/recorr[eê]ncia|dia 10|55/i);
  const followupIds = await waitForDelta("commitments", followupBefore, 1);
  const followup = (
    await rows("commitments", "id,amount,description,commitment_type,frequency,due_day")
  ).find((row) => row.id === followupIds[0]);
  expect(followup).toMatchObject({
    amount: 55,
    commitment_type: "recurring",
    frequency: "monthly",
    due_day: 10,
  });

  const netflixBefore = await ids("transactions");
  const settlementsBefore = await ids("card_settlements");
  const netflix = await sendChatMessage(page, "Paguei a Netflix com o cartão Nubank, 65 reais");
  expect(netflix).toMatch(/gasto|65,00|netflix/i);
  const netflixIds = await waitForDelta("transactions", netflixBefore, 1);
  expect(await ids("card_settlements")).toEqual(settlementsBefore);
  const netflixRow = (
    await rows("transactions", "id,amount,category,payment_method,description")
  ).find((row) => row.id === netflixIds[0]);
  expect(netflixRow).toMatchObject({
    amount: 65,
    category: "Assinaturas",
    payment_method: "credit_card",
  });

  const settlementBefore = await ids("card_settlements");
  const settlementPrompt = await sendChatMessage(page, "Paguei a fatura do Nubank");
  expect(settlementPrompt).toMatch(/confirm|registrar|pagamento/i);
  expect(await ids("card_settlements")).toEqual(settlementBefore);
  const cancelReply = await sendChatMessage(page, "não");
  expect(cancelReply).toMatch(/não registrei|nao registrei|cancel/i);
  expect(await ids("card_settlements")).toEqual(settlementBefore);

  const pizzaBefore = await ids("transactions");
  const pizzaPrompt = await sendChatMessage(page, "Gastei 99 ontem com uma pizza");
  expect(pizzaPrompt).toMatch(/como você pagou|como voce pagou|pix|dinheiro|débito|debito|cartão/i);
  expect(await ids("transactions")).toEqual(pizzaBefore);
  const pizzaReply = await sendChatMessage(page, "Pix");
  expect(pizzaReply).toMatch(/gasto|99,00/i);
  const pizzaIds = await waitForDelta("transactions", pizzaBefore, 1);
  const pizza = (await rows("transactions", "id,amount,category,payment_method,occurred_at")).find(
    (row) => row.id === pizzaIds[0],
  );
  expect(pizza).toMatchObject({ amount: 99, category: "Alimentação", payment_method: "pix" });
});

test.afterAll(async () => {
  if (!auth) return;
  for (const table of ["card_settlements", "transactions", "commitments", "chat_messages"]) {
    const created = delta(baseline.get(table)!, await ids(table));
    for (const id of created)
      await rest(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  for (const table of ["transactions", "commitments", "card_settlements", "chat_messages"])
    expect(await ids(table)).toEqual(baseline.get(table));
});
