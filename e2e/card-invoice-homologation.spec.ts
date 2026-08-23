import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import {
  deleteOwnedE2ERows,
  login,
  ownedRowsSince,
  readE2ERows,
  sendChatMessage,
  snapshotE2ERowIds,
} from "./helpers";

type Card = { id: string; name: string; active: boolean; due_day: number | null };
type Transaction = {
  id: string;
  kind: string;
  amount: number;
  card_id: string | null;
  payment_method: string | null;
  billing_due_date: string | null;
  installment_total: number | null;
};
type Settlement = { id: string; card_id: string; billing_due_date: string; amount: number };
type CashSetting = { opening_balance: number };

const ready = hasE2ECredentials();
test.skip(!ready, "Defina as credenciais da conta E2E dedicada para executar CARD-001.");
test.describe.configure({ mode: "serial" });

const trackedTables = ["transactions", "commitments", "card_settlements", "chat_messages"] as const;
let baseline: Record<string, string[]> = {};
let owned: Record<string, string[]> = {};

function money(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

async function rows<T>(table: string, select: string): Promise<T[]> {
  return readE2ERows<T>(table, select);
}

function metric(
  page: import("@playwright/test").Page,
  label: string,
  value: number,
): import("@playwright/test").Locator {
  return page
    .getByText(label, { exact: true })
    .locator("..")
    .getByText(money(value), { exact: true });
}

async function cashBalance(): Promise<number> {
  const [settings, transactions, settlements] = await Promise.all([
    rows<CashSetting>("cash_balance_settings", "opening_balance"),
    rows<{ kind: string; amount: number; payment_method: string | null }>(
      "transactions",
      "kind,amount,payment_method",
    ),
    rows<{ amount: number }>("card_settlements", "amount"),
  ]);
  const opening = Number(settings[0]?.opening_balance ?? 0);
  const transactionCash = transactions.reduce(
    (sum, row) =>
      sum +
      (row.kind === "income" ? Number(row.amount) : 0) -
      (row.kind === "expense" && row.payment_method !== "credit_card" ? Number(row.amount) : 0),
    0,
  );
  return opening + transactionCash - settlements.reduce((sum, row) => sum + Number(row.amount), 0);
}

async function waitForTransaction(before: string[]): Promise<Transaction> {
  await expect
    .poll(
      async () =>
        (
          await rows<Transaction>(
            "transactions",
            "id,kind,amount,card_id,payment_method,billing_due_date,installment_total",
          )
        ).filter((row) => !before.includes(row.id)).length,
      { timeout: 30_000 },
    )
    .toBe(1);
  const created = (
    await rows<Transaction>(
      "transactions",
      "id,kind,amount,card_id,payment_method,billing_due_date,installment_total",
    )
  ).filter((row) => !before.includes(row.id));
  return created[0]!;
}

test("CARD-001 Onda 4 — homologação financeira longitudinal", async ({ page }) => {
  test.setTimeout(240_000);
  baseline = await snapshotE2ERowIds(trackedTables);
  const cards = await rows<Card>("credit_cards", "id,name,active,due_day");
  const card =
    cards.find((item) => /nubank/i.test(item.name) && item.active && item.due_day) ??
    cards.find((item) => item.active && item.due_day);
  if (!card) throw new Error("A conta E2E não possui cartão ativo com vencimento.");

  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await login(page);

    const beforeSimple = baseline.transactions ?? [];
    const simplePhrase = `Gastei 87,65 no cartão ${card.name}`;
    await expect(sendChatMessage(page, simplePhrase)).resolves.toMatch(/87,65|registr|cartão/i);
    const simple = await waitForTransaction(beforeSimple);
    expect(simple).toMatchObject({
      card_id: card.id,
      payment_method: "credit_card",
      amount: 87.65,
    });
    expect(simple.billing_due_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const beforeInstallment = [...(await snapshotE2ERowIds(trackedTables)).transactions];
    const installmentPhrase = `Comprei um ventilador de 500 em 3 vezes no ${card.name}`;
    await expect(sendChatMessage(page, installmentPhrase)).resolves.toMatch(
      /500|166,67|parcela|registr/i,
    );
    const installment = await waitForTransaction(beforeInstallment);
    expect(installment).toMatchObject({ card_id: card.id, payment_method: "credit_card" });
    expect(installment.installment_total).toBe(3);
    const commitments = await rows<{ id: string; installment_current: number | null }>(
      "commitments",
      "id,installment_current",
    );
    expect(commitments.some((item) => item.installment_current != null)).toBe(true);

    await page.goto("/dashboard");
    const dashboardLink = page
      .getByRole("link", { name: new RegExp(`Ver fatura do ${card.name}`, "i") })
      .first();
    await expect(dashboardLink).toBeVisible();
    const dashboardHref = await dashboardLink.getAttribute("href");
    expect(dashboardHref).toContain(`/cartoes/${card.id}/faturas/${simple.billing_due_date}`);
    await dashboardLink.click();
    await expect(
      page.getByRole("heading", { name: new RegExp(`Fatura do cartão ${card.name}`, "i") }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Compras da fatura", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("87,65").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Detalhar/ }).first()).toBeVisible();
    await page
      .getByRole("button", { name: /Detalhar/ })
      .first()
      .click();
    const detail = page.getByRole("dialog");
    await expect(detail).toBeVisible();
    await expect(detail.getByText(/Método de pagamento|Cartão|Vencimento/i).first()).toBeVisible();
    await expect(
      detail.getByRole("button", { name: /editar|excluir|pagar|antecipar|contestar/i }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    const invoiceLink = page.getByRole("link", { name: "Voltar" });
    await invoiceLink.click();
    await page.getByRole("tab", { name: "Cartões" }).click();
    const cardsLink = page
      .getByRole("link", { name: new RegExp(`Ver fatura do ${card.name}`, "i") })
      .first();
    await expect(cardsLink).toBeVisible();
    expect(await cardsLink.getAttribute("href")).toContain(
      `/cartoes/${card.id}/faturas/${simple.billing_due_date}`,
    );
    await cardsLink.click();
    await expect(
      page.getByRole("heading", { name: new RegExp(`Fatura do cartão ${card.name}`, "i") }),
    ).toBeVisible();

    await page.goto(`/cartoes/${card.id}/faturas/${installment.billing_due_date}`);
    await expect(page.getByText(/Parcela \d+\/3/).first()).toBeVisible();
    await expect(page.getByText("R$ 166,67").first()).toBeVisible();
    await expect(page.getByText("R$ 500,00")).toHaveCount(0);
    await page.goto(`/cartoes/${card.id}/faturas/${simple.billing_due_date}`);

    const settlementsBefore = await rows<Settlement>(
      "card_settlements",
      "id,card_id,billing_due_date,amount",
    );
    const transactionsBeforePayment = await rows<Transaction>(
      "transactions",
      "id,kind,amount,card_id,payment_method,billing_due_date,installment_total",
    );
    const targetDueDate = simple.billing_due_date!;
    const targetCharges = transactionsBeforePayment.filter(
      (row) =>
        row.card_id === card.id &&
        row.billing_due_date === targetDueDate &&
        row.payment_method === "credit_card",
    );
    const grossBefore = targetCharges.reduce((sum, row) => sum + Number(row.amount), 0);
    const targetPaidBefore = settlementsBefore
      .filter((row) => row.card_id === card.id && row.billing_due_date === targetDueDate)
      .reduce((sum, row) => sum + Number(row.amount), 0);
    const remainingBefore = Math.max(grossBefore - targetPaidBefore, 0);
    expect(remainingBefore).toBeGreaterThan(10);
    const partialAmount = Math.min(10, Number(remainingBefore.toFixed(2)));
    const cashBefore = await cashBalance();

    const partialPhrase = `Paguei ${partialAmount.toFixed(2).replace(".", ",")} reais da fatura do ${card.name}`;
    const partialProposal = await sendChatMessage(page, partialPhrase);
    expect(partialProposal).toMatch(/confirma|registrar|pagamento|fatura/i);
    await expect(sendChatMessage(page, "sim")).resolves.toMatch(
      /pagamento|registrado|restante|fatura/i,
    );
    const afterPartialSettlements = await rows<Settlement>(
      "card_settlements",
      "id,card_id,billing_due_date,amount",
    );
    const newPartial = afterPartialSettlements.filter(
      (row) => !settlementsBefore.some((before) => before.id === row.id),
    );
    expect(newPartial).toHaveLength(1);
    expect(Number(newPartial[0]!.amount)).toBe(partialAmount);
    const partialPaid = targetPaidBefore + partialAmount;
    expect(partialPaid).toBeGreaterThan(targetPaidBefore);
    expect(Math.max(grossBefore - partialPaid, 0)).toBe(
      Math.max(remainingBefore - partialAmount, 0),
    );
    await page.goto(`/cartoes/${card.id}/faturas/${targetDueDate}`);
    await expect(metric(page, "Total da fatura", grossBefore)).toBeVisible();
    await expect(metric(page, "Pago", partialPaid)).toBeVisible();
    await expect(
      metric(page, "Restante", Math.max(remainingBefore - partialAmount, 0)),
    ).toBeVisible();
    expect(await cashBalance()).toBeCloseTo(cashBefore - partialAmount, 2);
    await expect(page.getByText("Pagamentos da fatura")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Pagamentos da fatura" }).getByText(money(partialAmount)),
    ).toBeVisible();

    const overpaymentAmount = Math.max(
      1,
      Math.ceil(Math.max(remainingBefore - partialAmount, 0) + 1),
    );
    const overpaymentBefore = await rows<Settlement>(
      "card_settlements",
      "id,card_id,billing_due_date,amount",
    );
    const overpaymentResponse = await sendChatMessage(
      page,
      `Paguei ${overpaymentAmount} reais da fatura do ${card.name}`,
    );
    expect(overpaymentResponse).toMatch(/não|nao|excede|restante|bloque|maior|fatura/i);
    expect(
      await rows<Settlement>("card_settlements", "id,card_id,billing_due_date,amount"),
    ).toEqual(overpaymentBefore);

    const remainingAmount = Math.max(remainingBefore - partialAmount, 0);
    const remainingProposal = await sendChatMessage(
      page,
      `Paguei o restante da fatura do ${card.name}`,
    );
    expect(remainingProposal).toMatch(/confirma|restante|fatura|pagamento/i);
    await expect(sendChatMessage(page, "sim")).resolves.toMatch(/pago|registr|fatura|restante/i);
    const finalSettlements = await rows<Settlement>(
      "card_settlements",
      "id,card_id,billing_due_date,amount",
    );
    const runSettlements = finalSettlements.filter(
      (row) => !settlementsBefore.some((before) => before.id === row.id),
    );
    expect(runSettlements).toHaveLength(2);
    expect(runSettlements.reduce((sum, row) => sum + Number(row.amount), 0)).toBeCloseTo(
      partialAmount + remainingAmount,
      2,
    );
    expect(grossBefore).toBe(targetCharges.reduce((sum, row) => sum + Number(row.amount), 0));
    expect(Math.max(grossBefore - (targetPaidBefore + partialAmount + remainingAmount), 0)).toBe(0);
    expect(await cashBalance()).toBeCloseTo(cashBefore - partialAmount - remainingAmount, 2);
    expect(
      (
        await rows<Transaction>(
          "transactions",
          "id,kind,amount,card_id,payment_method,billing_due_date,installment_total",
        )
      ).filter((row) => !transactionsBeforePayment.some((before) => before.id === row.id)),
    ).toHaveLength(0);
    await page.goto(`/cartoes/${card.id}/faturas/${targetDueDate}`);
    await page.reload();
    await expect(metric(page, "Total da fatura", grossBefore)).toBeVisible();
    await expect(
      metric(page, "Pago", targetPaidBefore + partialAmount + remainingAmount),
    ).toBeVisible();
    await expect(page.getByText("Restante").locator("..").getByText("R$ 0,00")).toBeVisible();
  } finally {
    owned = await ownedRowsSince(baseline, trackedTables);
    await deleteOwnedE2ERows(owned);
    expect(await snapshotE2ERowIds(trackedTables)).toEqual(baseline);
  }
});
