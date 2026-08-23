import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

type Auth = { accessToken: string; userId: string };
type Card = {
  id: string;
  name: string;
  active: boolean;
  closing_day: number | null;
  due_day: number | null;
};
type Transaction = {
  id: string;
  amount: number;
  card_id: string | null;
  billing_due_date: string | null;
};
type Commitment = { id: string };

const ready = hasE2ECredentials();
test.skip(!ready, "Defina as credenciais da conta E2E dedicada para executar 24F.");
test.describe.configure({ mode: "serial" });

let auth: Auth;
let initialCards: Card[] = [];
let initialTransactionIds = new Set<string>();
let initialCommitmentIds = new Set<string>();
let initialChatMessageIds = new Set<string>();
const createdTransactionIds: string[] = [];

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
  const data = (await response.json()) as { access_token?: string; user?: { id?: string } };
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

async function cards(): Promise<Card[]> {
  return rest<Card[]>(
    "credit_cards?select=id,name,active,closing_day,due_day&order=created_at.asc",
  );
}
async function transactions(): Promise<Transaction[]> {
  return rest<Transaction[]>("transactions?select=id,amount,card_id,billing_due_date");
}
async function commitments(): Promise<Commitment[]> {
  return rest<Commitment[]>("commitments?select=id");
}
async function chatMessageIds(): Promise<string[]> {
  const rows = await rest<Array<{ id: string }>>("chat_messages?select=id");
  return rows.map((row) => row.id);
}
async function setCycle(
  card: Card,
  closingDay: number | null,
  dueDay: number | null,
): Promise<void> {
  await rest(`credit_cards?id=eq.${encodeURIComponent(card.id)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ closing_day: closingDay, due_day: dueDay }),
  });
}
async function waitForNewTransaction(before: Set<string>): Promise<Transaction> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const rows = (await transactions()).filter((row) => !before.has(row.id));
    if (rows.length === 1) return rows[0]!;
    if (rows.length > 1) throw new Error("A consulta de compra criou mais de uma transaction.");
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("Transaction E2E não materializada.");
}

test.beforeAll(async () => {
  auth = await authenticate();
  const [cardRows, transactionRows, commitmentRows, messageRows] = await Promise.all([
    cards(),
    transactions(),
    commitments(),
    chatMessageIds(),
  ]);
  initialCards = cardRows;
  initialTransactionIds = new Set(transactionRows.map((row) => row.id));
  initialCommitmentIds = new Set(commitmentRows.map((row) => row.id));
  initialChatMessageIds = new Set(messageRows);
  if (!cardRows.find((card) => card.active))
    throw new Error("A conta E2E não possui cartão ativo.");
});

test.afterAll(async () => {
  for (const id of createdTransactionIds) {
    await rest(`transactions?id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  }
  for (const id of (await chatMessageIds()).filter((value) => !initialChatMessageIds.has(value))) {
    await rest(`chat_messages?id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  }
  for (const card of initialCards) await setCycle(card, card.closing_day, card.due_day);
  expect(await cards()).toEqual(initialCards);
  expect(new Set((await transactions()).map((row) => row.id))).toEqual(initialTransactionIds);
  expect(new Set((await commitments()).map((row) => row.id))).toEqual(initialCommitmentIds);
  expect(new Set(await chatMessageIds())).toEqual(initialChatMessageIds);
});

test("24F — consultas de fatura projetada são determinísticas e read-only", async ({ page }) => {
  test.setTimeout(180_000);
  const cardA = initialCards.find((card) => card.active)!;
  await setCycle(cardA, 20, 28);

  await page.goto("/");
  await page.evaluate(async () => {
    if ("serviceWorker" in navigator) {
      for (const registration of await navigator.serviceWorker.getRegistrations())
        await registration.unregister();
    }
    for (const key of await caches.keys()) await caches.delete(key);
  });
  await login(page);

  const beforeTransactions = new Set((await transactions()).map((row) => row.id));
  const firstReply = await sendChatMessage(
    page,
    `Comprei 11 reais no cartão ${cardA.name} em 17/08/2026`,
  );
  expect(firstReply).not.toMatch(/não consegui|não encontrei/i);
  const first = await waitForNewTransaction(beforeTransactions);
  createdTransactionIds.push(first.id);
  expect(first).toMatchObject({ amount: 11, card_id: cardA.id, billing_due_date: "2026-08-28" });

  const beforeSecond = new Set((await transactions()).map((row) => row.id));
  await sendChatMessage(page, `Comprei 12 reais no cartão ${cardA.name} em 21/08/2026`);
  const second = await waitForNewTransaction(beforeSecond);
  createdTransactionIds.push(second.id);
  expect(second).toMatchObject({ amount: 12, card_id: cardA.id, billing_due_date: "2026-09-28" });

  const txBeforeQueries = new Set((await transactions()).map((row) => row.id));
  const commitmentsBeforeQueries = new Set((await commitments()).map((row) => row.id));
  const cardsBeforeQueries = await cards();
  const invoice = await sendChatMessage(page, `Quanto vai vir minha fatura do ${cardA.name}?`);
  expect(invoice).toMatch(/fatura projetada|R\$\s*11,00|11,00/i);
  expect(await sendChatMessage(page, `Quando fecha meu ${cardA.name}?`)).toMatch(/fecha dia 20/i);
  expect(await sendChatMessage(page, `Quando vence meu ${cardA.name}?`)).toMatch(/vence dia 28/i);
  expect(await sendChatMessage(page, "Quanto tenho de cartão para pagar este mês?")).toMatch(
    /R\$\s*23,00|23,00/i,
  );
  expect(new Set((await transactions()).map((row) => row.id))).toEqual(txBeforeQueries);
  expect(new Set((await commitments()).map((row) => row.id))).toEqual(commitmentsBeforeQueries);
  expect(await cards()).toEqual(cardsBeforeQueries);
});
