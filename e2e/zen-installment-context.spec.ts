import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, readE2ERows, sendChatMessage, snapshotE2ERowIds } from "./helpers";

type Auth = { accessToken: string; userId: string };
type Card = { id: string; name: string; active: boolean };
type Transaction = {
  id: string;
  amount: number;
  description: string;
  parceled: boolean;
  installment_number: number | null;
  installment_total: number | null;
  installment_total_amount: number | null;
  payment_method: string | null;
  card_id: string | null;
  commitment_id: string | null;
  billing_closing_date: string | null;
  billing_due_date: string | null;
};
type Commitment = {
  id: string;
  description: string;
  amount: number;
  installment_total: number | null;
  installment_current: number | null;
  installment_total_amount: number | null;
  payment_method: string | null;
  card_id: string | null;
};

const ready = hasE2ECredentials();
test.skip(!ready, "Defina as credenciais da conta E2E dedicada.");
test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const trackedTables = ["card_settlements", "transactions", "commitments", "chat_messages"] as const;

function config(): { url: string; key: string } {
  const url =
    process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Configuração pública E2E ausente.");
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
  if (!response.ok) throw new Error(`Autenticação E2E falhou (status=${response.status}).`);
  const data = (await response.json()) as { access_token?: string; user?: { id?: string } };
  if (!data.access_token || !data.user?.id) throw new Error("Identidade E2E inválida.");
  return { accessToken: data.access_token, userId: data.user.id };
}

async function deleteOwnedRow(auth: Auth, table: string, id: string): Promise<void> {
  const { url, key } = config();
  const response = await fetch(
    `${url}/rest/v1/${table}?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
    {
      method: "DELETE",
      headers: {
        apikey: key,
        Authorization: `Bearer ${auth.accessToken}`,
        Prefer: "return=minimal",
      },
    },
  );
  if (!response.ok) throw new Error(`Cleanup E2E falhou em ${table} (status=${response.status}).`);
}

function byId<T extends { id: string }>(rows: T[]): T[] {
  return [...rows].sort((left, right) => left.id.localeCompare(right.id));
}

async function transactions(): Promise<Transaction[]> {
  return readE2ERows<Transaction>(
    "transactions",
    "id,amount,description,parceled,installment_number,installment_total,installment_total_amount,payment_method,card_id,commitment_id,billing_closing_date,billing_due_date",
  );
}

async function commitments(): Promise<Commitment[]> {
  return readE2ERows<Commitment>(
    "commitments",
    "id,description,amount,installment_total,installment_current,installment_total_amount,payment_method,card_id",
  );
}

async function waitForDelta(table: "transactions" | "commitments", before: string[], size: number) {
  await expect
    .poll(
      async () => {
        const current = await snapshotE2ERowIds([table]);
        return (current[table] ?? []).filter((id) => !before.includes(id)).length;
      },
      { timeout: 30_000 },
    )
    .toBe(size);
}

test("ZEN_INSTALLMENT_CONTEXT_001 — preserves creation context and installment integrity", async ({
  page,
}) => {
  const auth = await authenticate();
  const baselineIds = await snapshotE2ERowIds(trackedTables);
  const [baselineTransactions, baselineCommitments, baselineCards] = await Promise.all([
    transactions(),
    commitments(),
    readE2ERows<Card>("credit_cards", "id,name,active"),
  ]);
  const card = baselineCards.find(
    (item) => item.active && /^(?:mp|mercado pago)$/iu.test(item.name),
  );
  if (!card) throw new Error("A conta E2E dedicada não possui o cartão-fixture MP ativo.");
  const runMarker = `P46${Date.now()}`;

  try {
    await page.goto("/");
    await login(page);

    const first = `Comprei uma TV ${runMarker} em 10 vezes no ${card.name}`;
    await expect(sendChatMessage(page, first)).resolves.toMatch(/qual foi o valor/i);
    expect(
      (await transactions()).filter((row) => !baselineIds.transactions!.includes(row.id)),
    ).toHaveLength(0);
    await expect(sendChatMessage(page, "2550")).resolves.toMatch(/parcelamento.*2\.550,00.*10/i);
    await waitForDelta("commitments", baselineIds.commitments ?? [], 1);
    await waitForDelta("transactions", baselineIds.transactions ?? [], 1);

    const firstCommitment = (await commitments()).find(
      (row) => !baselineIds.commitments!.includes(row.id),
    );
    const firstTransaction = (await transactions()).find(
      (row) => !baselineIds.transactions!.includes(row.id),
    );
    expect(firstCommitment).toMatchObject({
      description: `TV ${runMarker}`,
      amount: 255,
      installment_total: 10,
      installment_total_amount: 2550,
      payment_method: "credit_card",
      card_id: card.id,
    });
    expect(firstTransaction).toMatchObject({
      amount: 255,
      parceled: true,
      installment_number: 1,
      installment_total: 10,
      installment_total_amount: 2550,
      card_id: card.id,
      commitment_id: firstCommitment?.id,
    });
    expect(firstTransaction?.billing_closing_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(firstTransaction?.billing_due_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(
      (await transactions()).filter(
        (row) => !baselineIds.transactions!.includes(row.id) && Number(row.amount) === 2550,
      ),
    ).toHaveLength(0);

    const beforeSeries = await snapshotE2ERowIds(["transactions", "commitments"]);
    const purchases = [
      [`Comprei uma TV completa ${runMarker}, 2550 em 10 vezes no ${card.name}`, 255, 2550],
      [`Comprei um celular ${runMarker}, foi 1500 em 10x no ${card.name}`, 150, 1500],
      [`Comprei um fogão DAKO ${runMarker}, foi 3100 em 10 vezes no ${card.name}`, 310, 3100],
      [`Comprei uma geladeira Brastemp ${runMarker}, 6500 em 10x no ${card.name}`, 650, 6500],
    ] as const;
    for (const [phrase] of purchases) {
      await expect(sendChatMessage(page, phrase)).resolves.toMatch(/parcelamento.*10 parcelas/i);
    }
    await waitForDelta("commitments", beforeSeries.commitments ?? [], 4);
    await waitForDelta("transactions", beforeSeries.transactions ?? [], 4);

    const seriesCommitments = (await commitments()).filter(
      (row) => !beforeSeries.commitments!.includes(row.id),
    );
    const seriesTransactions = (await transactions()).filter(
      (row) => !beforeSeries.transactions!.includes(row.id),
    );
    expect(new Set(seriesCommitments.map((row) => row.id)).size).toBe(4);
    expect(new Set(seriesTransactions.map((row) => row.id)).size).toBe(4);
    expect(seriesCommitments.map((row) => Number(row.amount)).sort((a, b) => a - b)).toEqual([
      150, 255, 310, 650,
    ]);
    expect(
      seriesCommitments.map((row) => Number(row.installment_total_amount)).sort((a, b) => a - b),
    ).toEqual([1500, 2550, 3100, 6500]);
    expect(seriesTransactions.map((row) => Number(row.amount)).sort((a, b) => a - b)).toEqual([
      150, 255, 310, 650,
    ]);
    expect(seriesTransactions.every((row) => row.installment_total === 10)).toBe(true);

    const latestInstallment = seriesTransactions.find((row) => Number(row.amount) === 650)!;
    const beforeUnsafeEdit = byId(await transactions());
    await expect(
      sendChatMessage(page, `Corrige o gasto da geladeira Brastemp ${runMarker} de 650 para 999`),
    ).resolves.toMatch(/não consigo alterar somente uma parcela/i);
    expect(byId(await transactions())).toEqual(beforeUnsafeEdit);
    expect((await transactions()).find((row) => row.id === latestInstallment.id)?.amount).toBe(650);

    const beforeConversion = {
      transactions: byId(await transactions()),
      commitments: byId(await commitments()),
    };
    await expect(sendChatMessage(page, "O gasto de 2550 foi parcelado em 10x")).resolves.toMatch(
      /não consigo converter automaticamente/i,
    );
    expect(byId(await transactions())).toEqual(beforeConversion.transactions);
    expect(byId(await commitments())).toEqual(beforeConversion.commitments);

    const beforeSimple = await snapshotE2ERowIds(["transactions"]);
    await expect(
      sendChatMessage(page, `Gastei 70 reais no Pix no mercado ${runMarker}`),
    ).resolves.toMatch(/70,00|registrei/i);
    await waitForDelta("transactions", beforeSimple.transactions ?? [], 1);
    const simple = (await transactions()).find(
      (row) => !beforeSimple.transactions!.includes(row.id),
    )!;
    expect(simple).toMatchObject({ amount: 70, parceled: false, commitment_id: null });
    await expect(sendChatMessage(page, "foi 80")).resolves.toMatch(/70,00.*80,00/i);
    expect((await transactions()).find((row) => row.id === simple.id)?.amount).toBe(80);
    expect((await transactions()).find((row) => row.id === latestInstallment.id)?.amount).toBe(650);
  } finally {
    const owned = await snapshotE2ERowIds(trackedTables);
    for (const table of trackedTables) {
      const before = new Set(baselineIds[table] ?? []);
      for (const id of (owned[table] ?? []).filter((value) => !before.has(value))) {
        await deleteOwnedRow(auth, table, id);
      }
    }

    const [afterIds, afterTransactions, afterCommitments, afterCards] = await Promise.all([
      snapshotE2ERowIds(trackedTables),
      transactions(),
      commitments(),
      readE2ERows<Card>("credit_cards", "id,name,active"),
    ]);
    expect(afterIds).toEqual(baselineIds);
    expect(byId(afterTransactions)).toEqual(byId(baselineTransactions));
    expect(byId(afterCommitments)).toEqual(byId(baselineCommitments));
    expect(byId(afterCards)).toEqual(byId(baselineCards));
  }
});
