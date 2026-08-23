import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(240_000);

type Auth = { accessToken: string; userId: string };
type Card = {
  id: string;
  name: string;
  active: boolean;
  closing_day: number | null;
  due_day: number | null;
};
type Row = {
  id: string;
  amount?: number;
  card_id?: string | null;
  billing_due_date?: string | null;
};

let auth: Auth;
let initialCards: Card[] = [];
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

async function rows(table: string, select: string): Promise<Row[]> {
  return rest<Row[]>(`${table}?select=${encodeURIComponent(select)}`);
}

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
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

async function patchCard(card: Card, values: Partial<Card>) {
  await rest(`credit_cards?id=eq.${encodeURIComponent(card.id)}`, {
    method: "PATCH",
    body: JSON.stringify(values),
  });
}

test.beforeAll(async () => {
  auth = await authenticate();
  const [cards, transactions, commitments, settlements, messages] = await Promise.all([
    rest<Card[]>("credit_cards?select=id,name,active,closing_day,due_day&order=created_at.asc"),
    ids("transactions"),
    ids("commitments"),
    ids("card_settlements"),
    ids("chat_messages"),
  ]);
  initialCards = cards;
  initialTransactions = transactions;
  initialCommitments = commitments;
  initialSettlements = settlements;
  initialMessages = messages;
});

test("remaining human card validation blocks", async ({ page }) => {
  const nubank = initialCards.find((card) => /nubank/i.test(card.name) && card.active);
  const xp = initialCards.find((card) => /xp/i.test(card.name) && card.active);
  if (!nubank || !xp) throw new Error("Dedicated E2E account needs active Nubank and XP cards.");

  await page.goto("/");
  await login(page);

  const dinnerBefore = await ids("transactions");
  await sendChatMessage(page, "Comprei um jantar de 42 reais no Nubank");
  const dinnerIds = delta(dinnerBefore, await ids("transactions"));
  expect(dinnerIds).toHaveLength(1);
  const dinner = (await rows("transactions", "id,amount,card_id,billing_due_date")).find(
    (row) => row.id === dinnerIds[0],
  )!;

  await page.goto("/dashboard");
  const invoiceCard = page
    .locator("li")
    .filter({ has: page.getByRole("button", { name: "Registrar pagamento" }) })
    .first();
  await expect(invoiceCard).toContainText(/A pagar|R\$/i);
  await invoiceCard.getByRole("button", { name: "Registrar pagamento" }).click();
  await expect(page.getByText(nubank.name).last()).toBeVisible();
  await expect(page.getByText(/vencimento|R\$/i).last()).toBeVisible();
  await page.getByRole("button", { name: /Pagar R\$.*restantes/i }).click();
  await expect(page.getByText("Pagamento da fatura registrado.")).toBeVisible();

  const paid = await rows("card_settlements", "id,amount,card_id,billing_due_date");
  const dinnerSettlement = paid.find(
    (row) => row.card_id === dinner.card_id && row.billing_due_date === dinner.billing_due_date,
  );
  expect(dinnerSettlement).toBeTruthy();
  expect(Number(dinnerSettlement!.amount)).toBeGreaterThanOrEqual(42);
  await page.reload();
  expect(
    (await rows("card_settlements", "id,amount,card_id,billing_due_date")).filter(
      (row) => row.id === dinnerSettlement!.id,
    ),
  ).toHaveLength(1);

  const negativeBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  for (const phrase of [
    "Paguei 50 reais da fatura do Nubank",
    "Paguei metade da fatura do Nubank",
    "Paguei só o mínimo do Nubank",
  ]) {
    await sendChatMessage(page, phrase);
    await noWrites(negativeBefore);
  }

  const xpBefore = await ids("transactions");
  await sendChatMessage(page, "Abasteci 60 reais no XP");
  const xpTransactions = delta(xpBefore, await ids("transactions"));
  expect(xpTransactions).toHaveLength(1);

  const afterUiSettlement = await ids("card_settlements");
  const retry = await sendChatMessage(page, "Paguei a fatura do Nubank");
  expect(retry).toMatch(/já está registrado|já foi registrado|já está paga/i);
  expect(await ids("card_settlements")).toEqual(afterUiSettlement);

  const queryBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  for (const phrase of [
    "Eu já paguei o Nubank esse mês?",
    "Quanto eu paguei da fatura do Nubank?",
    "Quando vence meu cartão?",
    "Qual cartão está com a maior fatura?",
  ]) {
    await sendChatMessage(page, phrase);
    await noWrites(queryBefore);
  }

  await patchCard(nubank, { active: false });
  const inactiveBefore = {
    transactions: await ids("transactions"),
    commitments: await ids("commitments"),
    settlements: await ids("card_settlements"),
  };
  const inactiveReply = await sendChatMessage(page, "Comprei um lanche de 30 reais no Nubank");
  expect(inactiveReply).toMatch(/desativado|não encontrei|não.*permit|como você pagou/i);
  await noWrites(inactiveBefore);
  await patchCard(nubank, { active: true, name: "Nubank Principal" });
  const renamedQuery = await sendChatMessage(page, "Quanto está a fatura do Nubank Principal?");
  expect(renamedQuery).not.toMatch(/qual cartão você quer/i);
  await patchCard(nubank, {
    active: nubank.active,
    name: nubank.name,
    closing_day: nubank.closing_day,
    due_day: nubank.due_day,
  });

  for (const path of ["/dashboard", "/historico", "/agenda", "/orcamentos", "/chat"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  }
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
  for (const card of initialCards)
    await patchCard(card, {
      name: card.name,
      active: card.active,
      closing_day: card.closing_day,
      due_day: card.due_day,
    });
  expect(await ids("transactions")).toEqual(initialTransactions);
  expect(await ids("commitments")).toEqual(initialCommitments);
  expect(await ids("card_settlements")).toEqual(initialSettlements);
  expect(await ids("chat_messages")).toEqual(initialMessages);
});
