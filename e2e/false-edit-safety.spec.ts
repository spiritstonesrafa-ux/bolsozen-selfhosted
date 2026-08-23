import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(240_000);

type Auth = { accessToken: string; userId: string };
type Card = { id: string; name: string; active: boolean };
type Transaction = {
  id: string;
  amount: number;
  kind: string;
  payment_method: string | null;
  card_id: string | null;
  occurred_at: string;
  description: string;
};

let auth: Auth;
let initialTransactions = new Set<string>();
let initialCommitments = new Set<string>();
let initialSettlements = new Set<string>();
let initialMessages = new Set<string>();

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
  const rows = await rest<Array<{ id: string }>>(`${table}?select=id`);
  return new Set(rows.map((row) => row.id));
}

async function transactions(): Promise<Transaction[]> {
  return rest<Transaction[]>(
    "transactions?select=id,amount,kind,payment_method,card_id,occurred_at,description",
  );
}

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

function localDateOffset(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

test.beforeAll(async () => {
  auth = await authenticate();
  [initialTransactions, initialCommitments, initialSettlements, initialMessages] =
    await Promise.all([
      ids("transactions"),
      ids("commitments"),
      ids("card_settlements"),
      ids("chat_messages"),
    ]);
});

test("complete new expenses never mutate a previous transaction", async ({ page }) => {
  const cards = await rest<Card[]>("credit_cards?select=id,name,active&order=created_at.asc");
  const nubank = cards.find((card) => card.active && /nubank/i.test(card.name));
  const xp = cards.find((card) => card.active && /xp/i.test(card.name));
  if (!nubank || !xp) throw new Error("Dedicated E2E account needs active Nubank and XP cards.");

  await page.goto("/");
  await login(page);

  const marketBefore = await ids("transactions");
  expect(
    await sendChatMessage(page, "Fiz compras no mercado e gastei 230 reais no Nubank"),
  ).toMatch(/Registrei seu gasto|R\$\s*230,00/i);
  const marketIds = delta(marketBefore, await ids("transactions"));
  expect(marketIds).toHaveLength(1);
  const market = (await transactions()).find((row) => row.id === marketIds[0])!;
  expect(market).toMatchObject({ amount: 230, payment_method: "credit_card", card_id: nubank.id });

  const padariaBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Gastei 35 reais na Padaria Rosa Bela, foi no Pix")).toMatch(
    /Registrei seu gasto|R\$\s*35,00/i,
  );
  const padariaIds = delta(padariaBefore, await ids("transactions"));
  expect(padariaIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === market.id)).toMatchObject({ amount: 230 });
  expect((await transactions()).find((row) => row.id === padariaIds[0])).toMatchObject({
    amount: 35,
    payment_method: "pix",
    card_id: null,
  });

  const medicineBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Comprei remédio por 48 reais, foi no débito")).toMatch(
    /Registrei seu gasto|R\$\s*48,00/i,
  );
  expect(delta(medicineBefore, await ids("transactions"))).toHaveLength(1);

  const fuelBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Abasteci 120 reais de gasolina, foi no XP")).toMatch(
    /Registrei seu gasto|R\$\s*120,00/i,
  );
  const fuelIds = delta(fuelBefore, await ids("transactions"));
  expect(fuelIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === fuelIds[0])).toMatchObject({
    amount: 120,
    payment_method: "credit_card",
    card_id: xp.id,
  });

  const restaurantBefore = await ids("transactions");
  expect(
    await sendChatMessage(page, "Ontem gastei 70 reais no restaurante, foi em dinheiro"),
  ).toMatch(/Registrei seu gasto|R\$\s*70,00/i);
  const restaurantIds = delta(restaurantBefore, await ids("transactions"));
  expect(restaurantIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === restaurantIds[0])).toMatchObject({
    amount: 70,
    payment_method: "cash",
    occurred_at: localDateOffset(-1),
  });

  const pizzaBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Comprei uma pizza por 60 reais no Pix")).toMatch(
    /Registrei seu gasto|R\$\s*60,00/i,
  );
  const pizzaIds = delta(pizzaBefore, await ids("transactions"));
  expect(pizzaIds).toHaveLength(1);
  expect(await sendChatMessage(page, "Corrige a pizza para 55 reais")).toMatch(
    /Atualizei|alterei|sucesso/i,
  );
  const editedPizza = (await transactions()).find((row) => row.id === pizzaIds[0]);
  expect(editedPizza).toMatchObject({ id: pizzaIds[0], amount: 55 });
  expect(delta(pizzaBefore, await ids("transactions"))).toEqual(pizzaIds);

  const groceriesBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Gastei 100 reais no mercado no Pix")).toMatch(
    /Registrei seu gasto|R\$\s*100,00/i,
  );
  const groceriesIds = delta(groceriesBefore, await ids("transactions"));
  expect(groceriesIds).toHaveLength(1);
  expect(await sendChatMessage(page, "Na verdade foram 92 reais")).toMatch(
    /Atualizei|alterei|sucesso/i,
  );
  expect((await transactions()).find((row) => row.id === groceriesIds[0])).toMatchObject({
    id: groceriesIds[0],
    amount: 92,
  });

  const finalBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Gastei 25 reais na padaria, foi no Pix")).toMatch(
    /Registrei seu gasto|R\$\s*25,00/i,
  );
  const finalIds = delta(finalBefore, await ids("transactions"));
  expect(finalIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === groceriesIds[0])).toMatchObject({
    amount: 92,
  });
});

test.afterAll(async () => {
  for (const id of delta(initialSettlements, await ids("card_settlements")))
    await rest(`card_settlements?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of delta(initialTransactions, await ids("transactions")))
    await rest(`transactions?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of delta(initialCommitments, await ids("commitments")))
    await rest(`commitments?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of delta(initialMessages, await ids("chat_messages")))
    await rest(`chat_messages?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });

  expect(await ids("transactions")).toEqual(initialTransactions);
  expect(await ids("commitments")).toEqual(initialCommitments);
  expect(await ids("card_settlements")).toEqual(initialSettlements);
  expect(await ids("chat_messages")).toEqual(initialMessages);
});
