import { expect, test } from "@playwright/test";
import { cardDueDateForMonth, formatCivilDate, nextCardDate } from "@/lib/projected-invoice.server";
import { getLocalDateString } from "@/lib/local-date";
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
  commitment_id: string | null;
  card_id: string | null;
  payment_method: string | null;
};
type Commitment = { id: string; installment_current: number | null };
type Settlement = { id: string; card_id: string; billing_due_date: string; amount: number };
type CashSettings = { user_id: string; opening_balance: number; activated_at: string };

const ready = hasE2ECredentials();
test.skip(!ready, "Defina as credenciais da conta E2E dedicada para executar 25E.");
test.describe.configure({ mode: "serial" });

let auth: Auth;
let initialCards: Card[] = [];
let initialTransactionIds = new Set<string>();
let initialCommitmentIds = new Set<string>();
let initialSettlementIds = new Set<string>();
let initialChatMessageIds = new Set<string>();
let initialCashSettings: CashSettings | null = null;
const createdTransactionIds: string[] = [];
const createdCommitmentIds: string[] = [];
const createdSettlementIds: string[] = [];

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
  if (!response.ok) throw new Error(`REST E2E falhou: HTTP ${response.status}`);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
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

async function snapshot(): Promise<void> {
  const [cards, transactions, commitments, settlements, settings, messages] = await Promise.all([
    rest<Card[]>("credit_cards?select=id,name,active,closing_day,due_day&order=created_at.asc"),
    rest<Transaction[]>("transactions?select=id,amount,commitment_id,card_id,payment_method"),
    rest<Commitment[]>("commitments?select=id,installment_current"),
    rest<Settlement[]>("card_settlements?select=id,card_id,billing_due_date,amount"),
    rest<CashSettings[]>("cash_balance_settings?select=user_id,opening_balance,activated_at"),
    rest<Array<{ id: string }>>("chat_messages?select=id"),
  ]);
  initialCards = cards;
  initialTransactionIds = new Set(transactions.map((row) => row.id));
  initialCommitmentIds = new Set(commitments.map((row) => row.id));
  initialSettlementIds = new Set(settlements.map((row) => row.id));
  initialCashSettings = settings[0] ?? null;
  initialChatMessageIds = new Set(messages.map((row) => row.id));
}

async function waitForTransaction(before: Set<string>): Promise<Transaction> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const rows = await rest<Transaction[]>(
      "transactions?select=id,amount,commitment_id,card_id,payment_method",
    );
    const created = rows.filter((row) => !before.has(row.id));
    if (created.length === 1) return created[0]!;
    if (created.length > 1) throw new Error("A compra criou mais de uma transaction.");
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("Transaction E2E não materializada.");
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

test.beforeAll(async () => {
  auth = await authenticate();
  await snapshot();
  if (!initialCards.find((card) => card.active))
    throw new Error("A conta E2E não possui cartão ativo.");
});

test("25E — dashboard e histórico permanecem legíveis no mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await login(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Saldo disponível", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Faturas a pagar", exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await page.goto("/historico");
  await expect(page.getByLabel("Buscar no histórico")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
});

test("25F-HUMAN-FIX-1 — resolve próxima fatura e mês explícito", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await login(page);
  const card =
    initialCards.find((row) => /xp/i.test(row.name)) ?? initialCards.find((row) => row.active);
  expect(card?.due_day).toEqual(expect.any(Number));
  const today = getLocalDateString();
  const genericExpected = formatCivilDate(nextCardDate(today, card!.due_day!));
  const explicitExpected = formatCivilDate(
    cardDueDateForMonth(Number(today.slice(0, 4)), 9, card!.due_day!),
  );
  const generic = await sendChatMessage(page, "Quanto vai vir minha fatura do XP?");
  expect(generic).toMatch(new RegExp(genericExpected));
  expect(generic).not.toMatch(/166,67/);
  const explicit = await sendChatMessage(
    page,
    "Quanto vai vir na fatura do XP que vence em setembro?",
  );
  expect(explicit).toMatch(new RegExp(explicitExpected));
  expect(explicit).not.toMatch(/166,67/);
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Faturas a pagar", exact: true })).toBeVisible();
  await expect(
    page.getByText(/Ainda não há movimentações neste mês|Despesas hoje/).first(),
  ).toBeVisible();
});

test.afterAll(async () => {
  for (const id of createdSettlementIds)
    await rest(`card_settlements?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of createdTransactionIds)
    await rest(`transactions?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of createdCommitmentIds)
    await rest(`commitments?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  const messages = await rest<Array<{ id: string }>>("chat_messages?select=id");
  for (const row of messages.filter((item) => !initialChatMessageIds.has(item.id)))
    await rest(`chat_messages?id=eq.${encodeURIComponent(row.id)}`, { method: "DELETE" });
  for (const card of initialCards) await setCycle(card, card.closing_day, card.due_day);
  if (!initialCashSettings)
    await rest(`cash_balance_settings?user_id=eq.${encodeURIComponent(auth.userId)}`, {
      method: "DELETE",
    });
  expect(
    await rest<Card[]>(
      "credit_cards?select=id,name,active,closing_day,due_day&order=created_at.asc",
    ),
  ).toEqual(initialCards);
  expect(
    new Set(
      (
        await rest<Transaction[]>(
          "transactions?select=id,amount,commitment_id,card_id,payment_method",
        )
      ).map((row) => row.id),
    ),
  ).toEqual(initialTransactionIds);
  expect(
    new Set(
      (await rest<Commitment[]>("commitments?select=id,installment_current")).map((row) => row.id),
    ),
  ).toEqual(initialCommitmentIds);
  expect(
    new Set(
      (await rest<Settlement[]>("card_settlements?select=id,card_id,billing_due_date,amount")).map(
        (row) => row.id,
      ),
    ),
  ).toEqual(initialSettlementIds);
});

test("25E — ativa caixa, materializa compra e registra pagamento sem double count", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const card = initialCards.find((row) => row.active)!;
  await setCycle(card, 20, 28);
  await page.goto("/");
  await login(page);
  await page.goto("/dashboard");

  if (!initialCashSettings) {
    await page.getByRole("button", { name: "Ativar acompanhamento de caixa" }).click();
    await page.getByRole("textbox", { name: "Saldo disponível" }).fill("240");
    await page.getByRole("button", { name: "Confirmar ativação" }).click();
    await expect(
      page.getByRole("heading", { name: "Saldo disponível", exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Saldo disponível", exact: true }),
    ).toBeVisible();
  }

  const before = new Set(
    (
      await rest<Transaction[]>(
        "transactions?select=id,amount,commitment_id,card_id,payment_method",
      )
    ).map((row) => row.id),
  );
  await sendChatMessage(page, `Comprei um ventilador de 500 em 3 vezes no ${card.name}`);
  const purchase = await waitForTransaction(before);
  createdTransactionIds.push(purchase.id);
  expect(purchase).toMatchObject({
    amount: 166.67,
    card_id: card.id,
    payment_method: "credit_card",
  });
  if (purchase.commitment_id) createdCommitmentIds.push(purchase.commitment_id);
  const commitment = purchase.commitment_id
    ? (
        await rest<Commitment[]>(
          `commitments?id=eq.${purchase.commitment_id}&select=id,installment_current`,
        )
      )[0]
    : null;
  expect(commitment?.installment_current).toBe(2);

  const secondCard = initialCards.find((row) => row.active && row.id !== card.id);
  let secondPurchase: Transaction | null = null;
  if (secondCard) {
    await setCycle(secondCard, 25, 5);
    const secondBefore = new Set(
      (
        await rest<Transaction[]>(
          "transactions?select=id,amount,commitment_id,card_id,payment_method",
        )
      ).map((row) => row.id),
    );
    await sendChatMessage(page, `Comprei uma TV de 450 em 10 vezes no ${secondCard.name}`);
    secondPurchase = await waitForTransaction(secondBefore);
    createdTransactionIds.push(secondPurchase.id);
    expect(secondPurchase).toMatchObject({
      amount: 45,
      card_id: secondCard.id,
      payment_method: "credit_card",
    });
    if (secondPurchase.commitment_id) createdCommitmentIds.push(secondPurchase.commitment_id);
  }

  await page.goto("/dashboard");
  await expect(page.getByText("Faturas a pagar")).toBeVisible();
  await page
    .locator("li")
    .filter({ hasText: card.name })
    .getByRole("button", { name: "Registrar pagamento" })
    .click();
  await page.getByRole("button", { name: /Pagar R\$.*restantes/ }).click();
  await expect(page.getByText("Pagamento da fatura registrado.")).toBeVisible();
  const settlements = await rest<Settlement[]>(
    "card_settlements?select=id,card_id,billing_due_date,amount",
  );
  const created = settlements.filter((row) => !initialSettlementIds.has(row.id));
  expect(created).toHaveLength(1);
  createdSettlementIds.push(created[0]!.id);
  expect(created[0]!.amount).toBe(166.67);
  if (!initialCashSettings) {
    await page.reload();
    await expect(page.getByText(/73,33/)).toBeVisible();
  }
  await page.goto("/historico");
  await expect(page.getByText("Pagamento de fatura").first()).toBeVisible();
  expect(
    (
      await rest<Transaction[]>(
        "transactions?select=id,amount,commitment_id,card_id,payment_method",
      )
    ).filter((row) => !initialTransactionIds.has(row.id)),
  ).toHaveLength(secondCard ? 2 : 1);

  if (secondCard && secondPurchase) {
    const beforeZenSettlement = await rest<Settlement[]>(
      "card_settlements?select=id,card_id,billing_due_date,amount",
    );
    const proposal = await sendChatMessage(page, `Paguei a fatura do ${secondCard.name}`);
    expect(proposal).toMatch(/saldo restante|registrar o pagamento/i);
    expect(
      await rest<Settlement[]>("card_settlements?select=id,card_id,billing_due_date,amount"),
    ).toHaveLength(beforeZenSettlement.length);
    const confirmation = await sendChatMessage(page, "sim");
    expect(confirmation).toMatch(/pagamento.*registrado|registrei.*saldo/i);
    const afterZenSettlement = await rest<Settlement[]>(
      "card_settlements?select=id,card_id,billing_due_date,amount",
    );
    const zenCreated = afterZenSettlement.filter((row) => !initialSettlementIds.has(row.id));
    expect(zenCreated).toHaveLength(2);
    const zenSettlement = zenCreated.find((row) => row.card_id === secondCard.id);
    expect(zenSettlement?.amount).toBe(45);
    if (zenSettlement) createdSettlementIds.push(zenSettlement.id);
    const query = await sendChatMessage(page, `Minha fatura do ${secondCard.name} está paga?`);
    expect(query).toMatch(/est[aá]\s+paga|pagamento registrado/i);
  }
});
