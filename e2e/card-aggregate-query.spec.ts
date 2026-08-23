import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(180_000);

type Auth = { accessToken: string; userId: string };
type Card = { id: string; name: string; active: boolean };
type Row = { id: string; amount?: number; card_id?: string | null };

let auth: Auth;
let baselineTransactions = new Set<string>();
let baselineCommitments = new Set<string>();
let baselineSettlements = new Set<string>();
let baselineMessages = new Set<string>();
const createdTransactions: string[] = [];
let createdCommitments: string[] = [];

function config() {
  return {
    url: process.env.E2E_SUPABASE_URL!,
    key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
  };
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
  const rows = await rest<Array<{ id: string }>>(`${table}?select=id`);
  return new Set(rows.map((row) => row.id));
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

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

async function transactionRows(): Promise<Row[]> {
  return rest<Row[]>("transactions?select=id,amount,card_id,kind,payment_method");
}

async function noWrites(before: {
  transactions: Set<string>;
  commitments: Set<string>;
  settlements: Set<string>;
}) {
  expect(delta(before.transactions, await ids("transactions"))).toHaveLength(0);
  expect(delta(before.commitments, await ids("commitments"))).toHaveLength(0);
  expect(delta(before.settlements, await ids("card_settlements"))).toHaveLength(0);
}

test.beforeAll(async () => {
  auth = await authenticate();
  [baselineTransactions, baselineCommitments, baselineSettlements, baselineMessages] =
    await Promise.all([
      ids("transactions"),
      ids("commitments"),
      ids("card_settlements"),
      ids("chat_messages"),
    ]);
});

test("real multi-card payable queries remain aggregate and read-only", async ({ page }) => {
  const cards = await rest<Card[]>("credit_cards?select=id,name,active&order=created_at.asc");
  const activeCards = cards.filter((card) => card.active);
  const nubank = activeCards.find((card) => /nubank/i.test(card.name));
  const xp = activeCards.find((card) => /xp/i.test(card.name));
  if (!nubank || !xp) throw new Error("Dedicated E2E account needs Nubank and XP cards.");

  await page.goto("/");
  await login(page);

  const firstBefore = await ids("transactions");
  await sendChatMessage(page, "Comprei um almoço de 35 reais no Nubank");
  const firstDelta = delta(firstBefore, await ids("transactions"));
  expect(firstDelta).toHaveLength(1);
  createdTransactions.push(firstDelta[0]!);
  createdCommitments = delta(baselineCommitments, await ids("commitments"));

  const secondBefore = await ids("transactions");
  await sendChatMessage(page, "Abasteci 60 reais no XP");
  const secondDelta = delta(secondBefore, await ids("transactions"));
  expect(secondDelta).toHaveLength(1);
  createdTransactions.push(secondDelta[0]!);
  createdCommitments = delta(baselineCommitments, await ids("commitments"));

  const createdRows = (await transactionRows()).filter((row) =>
    createdTransactions.includes(row.id),
  );
  expect(createdRows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ amount: 35, card_id: nubank.id }),
      expect.objectContaining({ amount: 60, card_id: xp.id }),
    ]),
  );
  const aggregateBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  const aggregate = await sendChatMessage(page, "Quanto tenho de cartão para pagar este mês?");
  expect(aggregate).not.toMatch(/qual cartão você quer|qual cart[aã]o/i);
  await noWrites(aggregateBefore);

  const cardsAggregateBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  expect(await sendChatMessage(page, "Quanto eu tenho pra pagar nos cartões?")).not.toMatch(
    /qual cartão você quer|qual cart[aã]o/i,
  );
  await noWrites(cardsAggregateBefore);

  for (const phrase of [
    `Quanto está a fatura do ${nubank.name}?`,
    `Quanto está a fatura do ${xp.name}?`,
  ]) {
    const before = {
      transactions: await ids("transactions"),
      commitments: await ids("commitments"),
      settlements: await ids("card_settlements"),
    };
    await sendChatMessage(page, phrase);
    await noWrites(before);
  }

  const ambiguousBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  const ambiguous = await sendChatMessage(page, "Quanto vai vir minha fatura?");
  expect(ambiguous).toMatch(
    /qual cartão|qual cart[aã]o|mais de um|análise por IA está desativada|an[aá]lise por IA/i,
  );
  await noWrites(ambiguousBefore);
});

test.afterAll(async () => {
  for (const id of createdTransactions)
    await rest(`transactions?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of createdCommitments)
    await rest(`commitments?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  const messages = await ids("chat_messages");
  for (const id of delta(baselineMessages, messages))
    await rest(`chat_messages?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });

  expect(await ids("transactions")).toEqual(baselineTransactions);
  expect(await ids("commitments")).toEqual(baselineCommitments);
  expect(await ids("card_settlements")).toEqual(baselineSettlements);
  expect(await ids("chat_messages")).toEqual(baselineMessages);
});
