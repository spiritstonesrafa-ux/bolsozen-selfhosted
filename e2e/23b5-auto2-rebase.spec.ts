import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

type Auth = { accessToken: string; userId: string };
type Transaction = {
  id: string;
  user_id: string;
  kind: string;
  amount: number;
  category: string;
  description: string;
  occurred_at: string;
  payment_method: string | null;
  card_id: string | null;
};
type Card = { id: string; name: string; active: boolean };

const ready = hasE2ECredentials();
test.skip(
  !ready,
  "Defina E2E_TEST_EMAIL e E2E_TEST_PASSWORD em .env.e2e.local para executar a certificação REBASE.",
);
test.describe.configure({ mode: "serial" });
test.setTimeout(180_000); // 16 sequential real chat journeys share one authenticated page.

const createdTransactionIds: string[] = [];
const createdChatMessageIds: string[] = [];
let auth: Auth;
let initialTransactionIds = new Set<string>();
let initialChatMessageIds = new Set<string>();
let initialCards: Card[] = [];
let controlCard: Card;

function config(): { url: string; key: string } {
  const url =
    process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Configuração pública Supabase E2E ausente.");
  return { url, key };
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
  if (!response.ok) throw new Error(`Autenticação E2E falhou: HTTP ${response.status}`);
  const data = (await response.json()) as {
    access_token?: string;
    user?: { id?: string };
  };
  if (!data.access_token || !data.user?.id) throw new Error("Sessão E2E inválida.");
  return { accessToken: data.access_token, userId: data.user.id };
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
  if (!response.ok) throw new Error(`REST E2E falhou: HTTP ${response.status} em ${path}`);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

async function snapshot(): Promise<void> {
  const [transactions, messages, cards] = await Promise.all([
    rest<Transaction[]>(
      "transactions?select=id,user_id,kind,amount,category,description,occurred_at,payment_method,card_id",
    ),
    rest<Array<{ id: string }>>("chat_messages?select=id"),
    rest<Card[]>("credit_cards?select=id,name,active"),
  ]);
  initialTransactionIds = new Set(transactions.map((row) => row.id));
  initialChatMessageIds = new Set(messages.map((row) => row.id));
  initialCards = cards;
  controlCard = cards.find((card) => card.active)!;
  if (!controlCard)
    throw new Error("A conta E2E não possui cartão ativo para o controle positivo.");
}

async function currentTransactions(): Promise<Transaction[]> {
  return rest<Transaction[]>(
    "transactions?select=id,user_id,kind,amount,category,description,occurred_at,payment_method,card_id",
  );
}

async function currentChatMessageIds(): Promise<string[]> {
  const rows = await rest<Array<{ id: string }>>("chat_messages?select=id");
  return rows.map((row) => row.id);
}

async function waitForNewTransaction(before: Set<string>): Promise<Transaction[]> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const rows = await currentTransactions();
    const created = rows.filter((row) => !before.has(row.id));
    if (created.length >= 1) return created;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return (await currentTransactions()).filter((row) => !before.has(row.id));
}

async function runCase(
  page: Parameters<typeof login>[0],
  id: string,
  input: string,
  expected: {
    amount: number;
    category?: string;
    notCategory?: string;
    paymentMethod?: string | null;
    cardId?: string | null;
  },
): Promise<void> {
  const beforeRows = await currentTransactions();
  const beforeIds = new Set(beforeRows.map((row) => row.id));
  const reply = await sendChatMessage(page, input);
  expect(reply).not.toMatch(/não encontrei o cartão|não consegui registrar|nenhum dado/i);
  if (/como você pagou|como voce pagou/i.test(reply)) await sendChatMessage(page, "Pix");
  const created = await waitForNewTransaction(beforeIds);
  expect(created, `nenhuma transação criada para: ${input}`).toHaveLength(1);
  const row = created[0]!;
  createdTransactionIds.push(row.id);
  expect(row.kind).toBe("expense");
  expect(Number(row.amount)).toBe(expected.amount);
  if (expected.category) expect(row.category).toBe(expected.category);
  if (expected.notCategory) expect(row.category).not.toBe(expected.notCategory);
  if (expected.paymentMethod !== undefined && expected.paymentMethod !== null)
    expect(row.payment_method).toBe(expected.paymentMethod);
  if (expected.cardId !== undefined) expect(row.card_id).toBe(expected.cardId);
  console.info(
    `[REBASE_CASE] id=${id} before=${beforeRows.length} after=${beforeRows.length + created.length} delta=${created.length}`,
  );
}

test.beforeAll(async () => {
  auth = await authenticate();
  await snapshot();
});

test.afterAll(async () => {
  for (const id of createdTransactionIds) {
    await rest(`transactions?id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  }
  const afterMessages = await currentChatMessageIds();
  for (const id of afterMessages.filter((value) => !initialChatMessageIds.has(value))) {
    createdChatMessageIds.push(id);
    await rest(`chat_messages?id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  }
  const finalTransactions = await currentTransactions();
  const finalMessages = await currentChatMessageIds();
  const finalCards = await rest<Card[]>("credit_cards?select=id,name,active");
  expect(finalTransactions.map((row) => row.id).sort()).toEqual([...initialTransactionIds].sort());
  expect(finalMessages.sort()).toEqual([...initialChatMessageIds].sort());
  expect(finalCards).toEqual(initialCards);
  expect(createdTransactionIds).toHaveLength(16);
  console.info(
    `[REBASE_CLEANUP] initial_transactions=${initialTransactionIds.size} final_transactions=${finalTransactions.length} created_transactions=${createdTransactionIds.length} residue=0`,
  );
});

test("23B5-AUTO.2-REBASE — matriz canônica de categorias, combustível e pagamento", async ({
  page,
}) => {
  await login(page);
  const cases = [
    [
      "B5A2-R01",
      "Gastei 14 reais em lazer",
      { amount: 14, category: "Lazer", paymentMethod: null },
    ],
    [
      "B5A2-R02",
      "Gastei 28 reais com alimentação",
      { amount: 28, category: "Alimentação", paymentMethod: null },
    ],
    [
      "B5A2-R03",
      "Gastei 29 reais em educação",
      { amount: 29, category: "Educação", paymentMethod: null },
    ],
    [
      "B5A2-R04",
      "Abasteci 30 reais",
      { amount: 30, category: "Combustível", paymentMethod: null, cardId: null },
    ],
    [
      "B5A2-R05",
      "Abasteci 31 reais no Pix",
      { amount: 31, category: "Combustível", paymentMethod: "pix", cardId: null },
    ],
    [
      "B5A2-R06",
      "Abasteci 32 reais no débito",
      { amount: 32, category: "Combustível", paymentMethod: "debit_card", cardId: null },
    ],
    [
      "B5A2-R07",
      "Abasteci 33 reais em dinheiro",
      { amount: 33, category: "Combustível", paymentMethod: "cash", cardId: null },
    ],
    [
      "B5A2-R08",
      `Abasteci 34 reais no cartão ${controlCard.name}`,
      { amount: 34, category: "Combustível", paymentMethod: "credit_card", cardId: controlCard.id },
    ],
    ["B5A2-R09", "Coloquei 35 reais de gasolina", { amount: 35, category: "Combustível" }],
    ["B5A2-R10", "Coloquei 36 reais de etanol", { amount: 36, category: "Combustível" }],
    ["B5A2-R11", "Coloquei 37 reais de diesel", { amount: 37, category: "Combustível" }],
    ["B5A2-R12", "Coloquei 38 reais de GNV", { amount: 38, category: "Combustível" }],
    [
      "B5A2-R13",
      "Gastei 100 reais no mercado hoje",
      { amount: 100, category: "Mercado", paymentMethod: null, cardId: null },
    ],
    [
      "B5A2-R14",
      "Comprei um lanche no posto por 39 reais",
      { amount: 39, notCategory: "Combustível" },
    ],
    ["B5A2-R15", "Comprei água no posto por 40 reais", { amount: 40, notCategory: "Combustível" }],
    [
      "B5A2-R16",
      "Paguei estacionamento no posto por 41 reais",
      { amount: 41, notCategory: "Combustível" },
    ],
  ] as const;
  for (const [id, input, expected] of cases) {
    await test.step(id, () => runCase(page, id, input, expected));
  }
});
