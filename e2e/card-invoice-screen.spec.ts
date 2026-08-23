import { expect, test } from "@playwright/test";
import { cardDueDateForMonth } from "@/lib/projected-invoice.server";
import { getLocalDateString } from "@/lib/local-date";
import { hasE2ECredentials } from "./env";
import {
  deleteOwnedE2ERows,
  login,
  ownedRowsSince,
  readE2ERows,
  sendChatMessage,
  snapshotE2ERowIds,
} from "./helpers";

type Card = {
  id: string;
  name: string;
  active: boolean;
  closing_day: number | null;
  due_day: number | null;
};

type Charge = { id: string; card_id: string; billing_due_date: string };

const ready = hasE2ECredentials();
test.skip(!ready, "Defina as credenciais da conta E2E dedicada para executar CARD-001.");

let card: Card;
let billingDueDate: string;
let hasCharge = false;
let owned: Record<string, string[]> = {};

test.afterEach(async () => {
  await deleteOwnedE2ERows(owned);
  owned = {};
});

async function authenticate(): Promise<{ url: string; key: string; token: string }> {
  const url =
    process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key!, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: process.env.E2E_TEST_EMAIL,
      password: process.env.E2E_TEST_PASSWORD,
    }),
  });
  if (!response.ok) throw new Error(`Autenticação E2E falhou (${response.status}).`);
  const data = (await response.json()) as { access_token?: string };
  if (!data.access_token) throw new Error("Sessão E2E inválida.");
  return { url: url!, key: key!, token: data.access_token };
}

async function read<T>(
  base: { url: string; key: string; token: string },
  path: string,
): Promise<T[]> {
  const response = await fetch(`${base.url}/rest/v1/${path}`, {
    headers: { apikey: base.key, Authorization: `Bearer ${base.token}` },
  });
  if (!response.ok) throw new Error(`Leitura E2E falhou (${response.status}).`);
  return (await response.json()) as T[];
}

test.beforeAll(async () => {
  const base = await authenticate();
  const cards = await read<Card>(base, "credit_cards?select=id,name,active,closing_day,due_day");
  card = cards.find((item) => item.active && item.due_day != null) ?? cards[0]!;
  if (!card?.due_day) throw new Error("A conta E2E não possui cartão consultável.");
  const today = getLocalDateString();
  billingDueDate = cardDueDateForMonth(
    Number(today.slice(0, 4)),
    Number(today.slice(5, 7)),
    card.due_day,
  );
  const charges = await read<Charge>(
    base,
    `transactions?select=id,card_id,billing_due_date&card_id=eq.${encodeURIComponent(card.id)}&billing_due_date=eq.${billingDueDate}&payment_method=eq.credit_card`,
  );
  hasCharge = charges.length > 0;
});

test("CARD-001 — fatura detalhada é legível no mobile e read-only", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await login(page);
  await page.goto(`/cartoes/${card.id}/faturas/${billingDueDate}`);

  await expect(page.getByRole("heading", { name: /Fatura do cartão/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Resumo da fatura", exact: true })).toBeVisible();
  await expect(page.getByText(/Pagamentos da fatura/).first()).toBeVisible();
  if (hasCharge) {
    await expect(
      page.getByRole("heading", { name: "Compras da fatura", exact: true }),
    ).toBeVisible();
  } else {
    await expect(page.getByText("Nenhuma compra encontrada nesta fatura.")).toBeVisible();
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("CARD-001 — fatura detalhada é legível no desktop", async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  await login(page);
  await page.goto(`/cartoes/${card.id}/faturas/${billingDueDate}`);

  await expect(page.getByRole("heading", { name: /Fatura do cartão/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Resumo da fatura", exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("CARD-001 — rota inválida apresenta not-found sem vazar dados", async ({ page }) => {
  await page.goto("/");
  await login(page);
  await page.goto(`/cartoes/not-a-uuid/faturas/${billingDueDate}`);
  await expect(
    page.getByRole("heading", { name: "Fatura não encontrada", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/user_id|token|senha/i)).toHaveCount(0);
});

test("CARD-001 — Cartões abre a fatura pelo cartão e ciclo canônicos", async ({ page }) => {
  await page.goto("/");
  await login(page);
  await page.goto("/orcamentos");
  await page.getByRole("tab", { name: "Cartões" }).click();

  const invoiceLink = page
    .getByRole("link", { name: new RegExp(`Ver fatura do ${card.name}`, "i") })
    .first();
  await expect(invoiceLink).toBeVisible();
  const href = await invoiceLink.getAttribute("href");
  expect(href).toMatch(new RegExp(`/cartoes/${card.id}/faturas/\\d{4}-\\d{2}-\\d{2}$`));
  await invoiceLink.click();
  await expect(
    page.getByRole("heading", { name: new RegExp(`Fatura do cartão ${card.name}`, "i") }),
  ).toBeVisible();
});

test("CARD-001 — Dashboard abre a fatura resumida sem listar compras", async ({ page }) => {
  const tables = ["transactions", "commitments", "chat_messages"] as const;
  const before = await snapshotE2ERowIds(tables);
  try {
    await page.goto("/");
    await login(page);
    await sendChatMessage(page, `Gastei 87,65 no cartão ${card.name}`);
    await page.goto("/dashboard");

    const invoiceLink = page
      .getByRole("link", { name: new RegExp(`Ver fatura do ${card.name}`, "i") })
      .first();
    await expect(invoiceLink).toBeVisible();
    const href = await invoiceLink.getAttribute("href");
    expect(href).toMatch(new RegExp(`/cartoes/${card.id}/faturas/\\d{4}-\\d{2}-\\d{2}$`));
    await expect(page.getByLabel("Faturas a pagar")).not.toContainText("Compras da fatura");
    await invoiceLink.click();
    await expect(
      page.getByRole("heading", { name: new RegExp(`Fatura do cartão ${card.name}`, "i") }),
    ).toBeVisible();
  } finally {
    owned = await ownedRowsSince(before, tables);
  }
});

test("CARD-001 — compra abre detalhe read-only e retorna o foco por teclado", async ({ page }) => {
  const tables = ["transactions", "commitments", "chat_messages"] as const;
  const before = await snapshotE2ERowIds(tables);
  try {
    await page.goto("/");
    await login(page);
    await sendChatMessage(page, `Gastei 123,45 no cartão ${card.name}`);
    const transactions = await readE2ERows<{
      id: string;
      card_id: string | null;
      billing_due_date: string | null;
      payment_method: string;
    }>("transactions", "id,card_id,billing_due_date,payment_method");
    const created = transactions.find(
      (row) =>
        !before.transactions.includes(row.id) &&
        row.card_id === card.id &&
        row.payment_method === "credit_card" &&
        row.billing_due_date,
    );
    expect(created).toBeDefined();
    await page.goto(`/cartoes/${card.id}/faturas/${created!.billing_due_date}`);

    const chargeButton = page.getByRole("button", { name: /Detalhar/ }).first();
    await expect(chargeButton).toBeVisible();
    await chargeButton.focus();
    await expect(chargeButton).toBeFocused();
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("Método de pagamento")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /close/i })).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: /editar|excluir|pagar|antecipar|contestar/i }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(chargeButton).toBeFocused();
  } finally {
    owned = await ownedRowsSince(before, tables);
  }
});
