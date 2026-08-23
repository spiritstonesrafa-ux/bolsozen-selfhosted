import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(180_000);

type Auth = { accessToken: string; userId: string };
type Card = { id: string; name: string; active: boolean };
type Transaction = {
  id: string;
  amount: number;
  payment_method: string | null;
  card_id: string | null;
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
  return rest<Transaction[]>("transactions?select=id,amount,payment_method,card_id,description");
}

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

async function expectNoWrites(before: {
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
  [initialTransactions, initialCommitments, initialSettlements, initialMessages] =
    await Promise.all([
      ids("transactions"),
      ids("commitments"),
      ids("card_settlements"),
      ids("chat_messages"),
    ]);
});

test("arbitrary merchants are not resolved as cards", async ({ page }) => {
  const cards = await rest<Card[]>("credit_cards?select=id,name,active&order=created_at.asc");
  const nubank = cards.find((card) => card.active && /nubank/i.test(card.name));
  const xp = cards.find((card) => card.active && /xp/i.test(card.name));
  if (!nubank || !xp) throw new Error("Dedicated E2E account needs active Nubank and XP cards.");

  await page.goto("/");
  await login(page);

  const amazonBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Gastei 80 reais na Amazon")).toMatch(
    /como você pagou|como voce pagou/i,
  );
  await expectNoWrites({
    transactions: amazonBefore,
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  });
  expect(await sendChatMessage(page, "Nubank")).toMatch(/Registrei seu gasto|R\$\s*80,00/i);
  const amazonIds = delta(amazonBefore, await ids("transactions"));
  expect(amazonIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === amazonIds[0])).toMatchObject({
    amount: 80,
    payment_method: "credit_card",
    card_id: nubank.id,
  });

  const chocolatesBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Comprei 6 chocolates por 48 reais na Cacau Show")).toMatch(
    /como você pagou|como voce pagou/i,
  );
  expect(await sendChatMessage(page, "Pix")).toMatch(/Registrei seu gasto|R\$\s*48,00/i);
  const chocolatesIds = delta(chocolatesBefore, await ids("transactions"));
  expect(chocolatesIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === chocolatesIds[0])).toMatchObject({
    amount: 48,
    payment_method: "pix",
    card_id: null,
  });

  const kabumBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Gastei 55 reais na Kabum")).toMatch(
    /como você pagou|como voce pagou/i,
  );
  expect(await sendChatMessage(page, "Foi no débito")).toMatch(/Registrei seu gasto|R\$\s*55,00/i);
  const kabumIds = delta(kabumBefore, await ids("transactions"));
  expect(kabumIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === kabumIds[0])).toMatchObject({
    amount: 55,
    payment_method: "debit_card",
    card_id: null,
  });

  const unsupportedBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  await sendChatMessage(page, "Ontem pedi 42 reais no iFood");
  await expectNoWrites(unsupportedBefore);

  const xpBefore = await ids("transactions");
  expect(await sendChatMessage(page, "Gastei 120 reais no Mercado Livre no cartão XP")).toMatch(
    /Registrei seu gasto|R\$\s*120,00/i,
  );
  const xpIds = delta(xpBefore, await ids("transactions"));
  expect(xpIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === xpIds[0])).toMatchObject({
    amount: 120,
    payment_method: "credit_card",
    card_id: xp.id,
  });

  const unknownBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  expect(await sendChatMessage(page, "Comprei 100 reais no cartão Santander")).toMatch(
    /não encontrei|qual cartão|forma de pagamento/i,
  );
  await expectNoWrites(unknownBefore);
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
