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

async function trackCreated(): Promise<void> {
  for (const [table, before] of [
    ["transactions", initialTransactions],
    ["commitments", initialCommitments],
    ["card_settlements", initialSettlements],
    ["chat_messages", initialMessages],
  ] as const) {
    const current = await ids(table);
    const known = created.get(table) ?? new Set<string>();
    for (const id of delta(before, current)) known.add(id);
    created.set(table, known);
  }
}

async function sendAndTrack(page: Parameters<typeof sendChatMessage>[0], text: string) {
  try {
    return await sendChatMessage(page, text);
  } finally {
    await trackCreated();
  }
}

async function cleanupCreated(): Promise<void> {
  for (const table of ["card_settlements", "transactions", "commitments", "chat_messages"]) {
    for (const id of created.get(table) ?? []) {
      await rest(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
    }
  }
  created.clear();
}

function localDateOffset(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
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
  created.clear();
});

test("location is not inferred as a payment card", async ({ page }) => {
  const cards = await rest<Card[]>("credit_cards?select=id,name,active&order=created_at.asc");
  const nubank = cards.find((card) => card.active && /nubank/i.test(card.name));
  if (!nubank) throw new Error("Dedicated E2E account needs an active Nubank card.");

  await page.goto("/");
  await login(page);

  const cinemaBefore = await ids("transactions");
  const cinemaClarification = await sendAndTrack(page, "Gastei 130 reais ontem no cinema");
  expect(cinemaClarification).toMatch(/como você pagou|como voce pagou/i);
  await expectNoWrites({
    transactions: cinemaBefore,
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  });

  const cinemaResponse = await sendAndTrack(page, "Nubank");
  expect(cinemaResponse).toMatch(/Registrei seu gasto|R\$\s*130,00/i);
  const cinemaIds = delta(cinemaBefore, await ids("transactions"));
  expect(cinemaIds).toHaveLength(1);
  const cinema = (await transactions()).find((row) => row.id === cinemaIds[0]);
  expect(cinema).toMatchObject({
    amount: 130,
    kind: "expense",
    payment_method: "credit_card",
    card_id: nubank.id,
    occurred_at: localDateOffset(-1),
  });
  expect(cinema?.description.toLowerCase()).toContain("cinema");

  const marketBefore = await ids("transactions");
  const marketClarification = await sendAndTrack(page, "Ontem gastei 85 reais no mercado");
  expect(marketClarification).toMatch(/como você pagou|como voce pagou/i);
  const marketResponse = await sendAndTrack(page, "Foi no Pix");
  expect(marketResponse).toMatch(/Registrei seu gasto|R\$\s*85,00/i);
  const marketIds = delta(marketBefore, await ids("transactions"));
  expect(marketIds).toHaveLength(1);
  expect((await transactions()).find((row) => row.id === marketIds[0])).toMatchObject({
    amount: 85,
    kind: "expense",
    payment_method: "pix",
    card_id: null,
    occurred_at: localDateOffset(-1),
  });

  const cancelledBefore = await ids("transactions");
  const cancelledClarification = await sendAndTrack(page, "Gastei 60 reais no restaurante");
  expect(cancelledClarification).toMatch(/como você pagou|como voce pagou/i);
  await sendAndTrack(page, "Esquece isso");
  await sendAndTrack(page, "Nubank");
  expect(await ids("transactions")).toEqual(cancelledBefore);

  const queryBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  const queryClarification = await sendAndTrack(page, "Gastei 45 reais na farmácia");
  expect(queryClarification).toMatch(/como você pagou|como voce pagou/i);
  await sendAndTrack(page, "Quanto está minha fatura do Nubank?");
  await expectNoWrites(queryBefore);
});

test.afterEach(async () => {
  await cleanupCreated();
});

test.afterAll(async () => {
  expect(await ids("transactions")).toEqual(initialTransactions);
  expect(await ids("commitments")).toEqual(initialCommitments);
  expect(await ids("card_settlements")).toEqual(initialSettlements);
  expect(await ids("chat_messages")).toEqual(initialMessages);
});
