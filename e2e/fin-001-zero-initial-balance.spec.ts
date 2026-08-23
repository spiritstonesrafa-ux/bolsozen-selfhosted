import { expect, test } from "@playwright/test";
import {
  deleteOwnedE2ERows,
  login,
  ownedRowsSince,
  sendChatMessage,
  snapshotE2ERowIds,
} from "./helpers";
import {
  assertIsolationGuards,
  authenticateForIsolation,
  canonicalHash,
  readOwnedRows,
  restoreCardFixtures,
  snapshot,
} from "./isolation-foundation";

const ownedTables = [
  "transactions",
  "commitments",
  "chat_messages",
  "category_budgets",
  "goals",
  "card_settlements",
] as const;

test("FIN-001: zero initial balance remains visible and reconciles after activity", async ({
  page,
}) => {
  const auth = await authenticateForIsolation();
  assertIsolationGuards({
    accountPurpose: process.env.E2E_ACCOUNT_PURPOSE || "",
    allowedEmail: process.env.E2E_RESET_ALLOWED_EMAIL || "",
    allowedUserId: process.env.E2E_RESET_ALLOWED_USER_ID || "",
    resetConfirmation: process.env.E2E_ALLOW_FULL_ACCOUNT_RESET || "",
    environment: process.env.E2E_ENVIRONMENT || "",
    workers: process.env.E2E_WORKERS || "",
    lockAcquired: true,
    sessionEmail: auth.email,
    sessionUserId: auth.userId,
  });
  const baseline = await snapshot(auth);
  const baselineHash = canonicalHash(baseline);
  const beforeIds = await snapshotE2ERowIds(ownedTables);
  const beforeSettings = await readOwnedRows(
    auth,
    "cash_balance_settings",
    "user_id,opening_balance",
  );
  expect(beforeSettings).toHaveLength(0);

  try {
    await login(page);
    await expect(page.getByLabel("Saldo disponível")).toContainText("Não configurado");
    await page.getByRole("button", { name: "Ativar acompanhamento de caixa" }).click();
    await page.getByLabel("Saldo disponível", { exact: true }).last().fill("0");
    await page.getByRole("button", { name: "Confirmar ativação" }).click();
    await expect(page.getByText("Acompanhamento de caixa ativado.")).toBeVisible();

    await page.reload();
    await expect(page.getByLabel("Saldo disponível")).toContainText("R$ 0,00");
    await expect(page.getByLabel("Saldo disponível")).not.toContainText("Não configurado");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByLabel("Saldo disponível")).toContainText("R$ 0,00");
    await expect(page.getByLabel("Saldo disponível")).toBeVisible();

    await sendChatMessage(page, "Recebi 100 reais");
    await sendChatMessage(page, "Gastei 40 reais no Pix");

    await page.goto("/dashboard");
    await expect(page.getByLabel("Saldo disponível")).toContainText("R$ 60,00");
    await expect(page.getByLabel("Saldo disponível")).not.toContainText(
      "Não foi possível carregar",
    );

    const transactions = await readOwnedRows<{
      id: string;
      kind: string;
      amount: number | string;
      payment_method: string | null;
    }>(auth, "transactions", "id,kind,amount,payment_method");
    const createdIds = new Set((await ownedRowsSince(beforeIds, ownedTables)).transactions);
    const createdTransactions = transactions.filter((row) => createdIds.has(row.id));
    expect(createdTransactions).toHaveLength(2);
    expect(createdTransactions.filter((row) => row.kind === "income")).toHaveLength(1);
    expect(createdTransactions.filter((row) => row.kind === "expense")).toHaveLength(1);
    expect(Number(createdTransactions.find((row) => row.kind === "income")?.amount)).toBe(100);
    expect(Number(createdTransactions.find((row) => row.kind === "expense")?.amount)).toBe(40);
    expect(createdTransactions.find((row) => row.kind === "expense")?.payment_method).toBe("pix");
  } finally {
    const created = await ownedRowsSince(beforeIds, ownedTables);
    await deleteOwnedE2ERows(created);
    const deleted = await fetch(
      `${process.env.E2E_SUPABASE_URL}/rest/v1/cash_balance_settings?user_id=eq.${encodeURIComponent(auth.userId)}`,
      {
        method: "DELETE",
        headers: {
          apikey: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
          Authorization: `Bearer ${auth.accessToken}`,
          Prefer: "return=minimal",
        },
      },
    );
    expect(deleted.ok).toBeTruthy();
    expect(
      await readOwnedRows(auth, "cash_balance_settings", "user_id,opening_balance"),
    ).toHaveLength(0);
    await restoreCardFixtures(auth);
    const after = await snapshot(auth);
    expect(canonicalHash(after)).toBe(baselineHash);
  }
});
