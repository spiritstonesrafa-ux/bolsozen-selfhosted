import { expect, test, type Page } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

type Card = {
  id: string;
  name: string;
  active: boolean;
  closing_day: number | null;
  due_day: number | null;
};
type Transaction = {
  id: string;
  kind: string;
  amount: number;
  payment_method: string | null;
  card_id: string | null;
  occurred_at: string;
  billing_closing_date: string | null;
  billing_due_date: string | null;
};

const ready = hasE2ECredentials();
test.skip(!ready, "Defina as credenciais da conta E2E dedicada para executar a homologação 24D.");
test.describe.configure({ mode: "serial" });

type Auth = { accessToken: string; userId: string };
let auth: Auth;
let initialCards: Card[] = [];
let initialTransactionIds = new Set<string>();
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
  return rest<Transaction[]>(
    "transactions?select=id,kind,amount,payment_method,card_id,occurred_at,billing_closing_date,billing_due_date",
  );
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

async function configureCard(
  page: Page,
  card: Card,
  closingDay: number | null,
  dueDay: number | null,
): Promise<void> {
  const cardElement = page.getByTestId("card-budget-card").filter({ hasText: card.name });
  await cardElement.getByRole("button", { name: `Editar ${card.name}` }).click();
  await page.getByLabel("Fecha dia").fill(closingDay == null ? "" : String(closingDay));
  await page.getByLabel("Vence dia").fill(dueDay == null ? "" : String(dueDay));
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(cardElement).toContainText(
    closingDay != null && dueDay != null ? `Fecha dia ${closingDay}` : "Ciclo da fatura",
  );
}

async function waitForNewTransaction(before: Set<string>): Promise<Transaction> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const created = (await transactions()).filter((row) => !before.has(row.id));
    if (created.length === 1) return created[0]!;
    if (created.length > 1) throw new Error("Ação E2E criou mais de uma transaction.");
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("A transaction E2E não foi materializada a tempo.");
}

async function purchase(
  page: Page,
  message: string,
  expected: { cardId: string; amount: number; closing: string | null; due: string | null },
): Promise<Transaction> {
  const before = new Set((await transactions()).map((row) => row.id));
  const reply = await sendChatMessage(page, message);
  expect(reply).not.toMatch(/não há cartão|não encontrei|não consegui registrar/i);
  const row = await waitForNewTransaction(before);
  createdTransactionIds.push(row.id);
  expect(row.kind).toBe("expense");
  expect(Number(row.amount)).toBe(expected.amount);
  expect(row.payment_method).toBe("credit_card");
  expect(row.card_id).toBe(expected.cardId);
  expect(row.billing_closing_date).toBe(expected.closing);
  expect(row.billing_due_date).toBe(expected.due);
  return row;
}

test.beforeAll(async () => {
  auth = await authenticate();
  const [cardRows, transactionRows, messageRows] = await Promise.all([
    cards(),
    transactions(),
    chatMessageIds(),
  ]);
  initialCards = cardRows;
  initialTransactionIds = new Set(transactionRows.map((row) => row.id));
  initialChatMessageIds = new Set(messageRows);
  if (cardRows.filter((card) => card.active).length < 2)
    throw new Error("A conta E2E precisa de dois cartões ativos existentes para UI06.");
});

test.afterAll(async () => {
  for (const id of createdTransactionIds) {
    await rest(`transactions?id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  }
  const afterMessages = await chatMessageIds();
  for (const id of afterMessages.filter((value) => !initialChatMessageIds.has(value))) {
    await rest(`chat_messages?id=eq.${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  }
  for (const card of initialCards) await setCycle(card, card.closing_day, card.due_day);
  expect(await cards()).toEqual(initialCards);
  expect(new Set((await transactions()).map((row) => row.id))).toEqual(initialTransactionIds);
  expect(new Set(await chatMessageIds())).toEqual(initialChatMessageIds);
});

test("24D — ciclo visual, persistência e integração billing", async ({ page }) => {
  test.setTimeout(240_000);
  const [cardA, cardB] = initialCards.filter((card) => card.active);
  if (!cardA || !cardB) throw new Error("Cartões E2E insuficientes.");

  await page.goto("/");
  await page.evaluate(async () => {
    if ("serviceWorker" in navigator) {
      for (const registration of await navigator.serviceWorker.getRegistrations())
        await registration.unregister();
    }
    for (const key of await caches.keys()) await caches.delete(key);
  });
  await login(page);
  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();
  await expect(page.getByRole("tabpanel")).toBeVisible();
  await expect(page.getByTestId("card-budget-card")).toHaveCount(
    initialCards.filter((card) => card.active).length,
  );

  await configureCard(page, cardB, null, 29);
  await configureCard(page, cardA, 20, 28);
  expect((await cards()).find((card) => card.id === cardA.id)).toMatchObject({
    closing_day: 20,
    due_day: 28,
  });
  await page.reload();
  await page.getByRole("tab", { name: "Cartões" }).click();
  await expect(page.getByTestId("card-budget-card").filter({ hasText: cardA.name })).toContainText(
    "Fecha dia 20",
  );

  const today = new Date();
  const purchaseDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const closingDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-20`;
  const dueDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-28`;
  await purchase(page, `Comprei 50 reais no cartão ${cardA.name} hoje`, {
    cardId: cardA.id,
    amount: 50,
    closing:
      today.getDate() <= 20
        ? closingDate
        : `${today.getFullYear()}-${String(today.getMonth() + 2).padStart(2, "0")}-20`,
    due:
      today.getDate() <= 20
        ? dueDate
        : `${today.getFullYear()}-${String(today.getMonth() + 2).padStart(2, "0")}-28`,
  });

  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();
  await configureCard(page, cardB, null, 30);
  await configureCard(page, cardA, null, 29);
  await expect(page.getByText("Ciclo incompleto")).toBeVisible();
  const partial = await purchase(page, "Comprei 13 reais no cartão que vence dia 29", {
    cardId: cardA.id,
    amount: 13,
    closing: null,
    due: null,
  });
  expect(partial.billing_closing_date).toBeNull();
  expect(partial.billing_due_date).toBeNull();

  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();
  await configureCard(page, cardA, 20, 28);
  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();
  await configureCard(page, cardB, 25, 28);
  const beforeAmbiguous = new Set((await transactions()).map((row) => row.id));
  const clarification = await sendChatMessage(page, "Comprei 12 reais no cartão que vence dia 28");
  expect(clarification).toMatch(/qual cartão|escolha|cartão/i);
  expect((await transactions()).filter((row) => !beforeAmbiguous.has(row.id))).toHaveLength(0);
  await sendChatMessage(page, cardA.name);
  await waitForNewTransaction(beforeAmbiguous).then((row) => {
    createdTransactionIds.push(row.id);
    expect(row.card_id).toBe(cardA.id);
  });

  const historical = await purchase(page, `Comprei 14 reais no cartão ${cardA.name} hoje`, {
    cardId: cardA.id,
    amount: 14,
    closing:
      today.getDate() <= 20
        ? closingDate
        : `${today.getFullYear()}-${String(today.getMonth() + 2).padStart(2, "0")}-20`,
    due:
      today.getDate() <= 20
        ? dueDate
        : `${today.getFullYear()}-${String(today.getMonth() + 2).padStart(2, "0")}-28`,
  });
  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();
  await configureCard(page, cardA, 18, 25);
  expect((await transactions()).find((row) => row.id === historical.id)).toMatchObject({
    billing_closing_date: historical.billing_closing_date,
    billing_due_date: historical.billing_due_date,
  });

  await configureCard(page, cardA, null, null);
  await expect(page.getByTestId("card-budget-card").filter({ hasText: cardA.name })).toContainText(
    "Não configurado",
  );
  const noCycle = await purchase(page, `Comprei 15 reais no cartão ${cardA.name} hoje`, {
    cardId: cardA.id,
    amount: 15,
    closing: null,
    due: null,
  });
  expect(noCycle.billing_closing_date).toBeNull();
  expect(noCycle.billing_due_date).toBeNull();
  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();
  await page.getByRole("button", { name: `Editar ${cardA.name}` }).click();
  await page.getByLabel("Fecha dia").fill("0");
  await expect(page.getByRole("button", { name: "Salvar", exact: true })).toBeDisabled();
  await page.getByLabel("Fecha dia").fill("31");
  await page.getByLabel("Vence dia").fill("32");
  await expect(page.getByRole("button", { name: "Salvar", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();
  await expect(page.locator("body")).not.toHaveCSS("overflow-x", "scroll");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByText("Orçamentos por cartão")).toBeVisible();
});
