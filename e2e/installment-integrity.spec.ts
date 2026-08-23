import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(240_000);
test.describe.configure({ mode: "serial" });

type Auth = { accessToken: string; userId: string };
type Row = { id: string; [key: string]: unknown };

let auth: Auth;
const baseline = new Map<string, Set<string>>();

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
  const rows = await rest<Row[]>(`${table}?select=id`);
  return new Set(rows.map((row) => row.id));
}

async function rows(table: string, select: string): Promise<Row[]> {
  return rest<Row[]>(`${table}?select=${encodeURIComponent(select)}&order=created_at.asc`);
}

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

async function waitForDelta(table: string, before: Set<string>, expected: number) {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const created = delta(before, await ids(table));
    if (created.length === expected) return created;
    if (created.length > expected) throw new Error(`Unexpected ${table} delta: ${created.length}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for ${expected} ${table}`);
}

test.beforeAll(async () => {
  auth = await authenticate();
  for (const table of ["transactions", "commitments", "card_settlements", "chat_messages"])
    baseline.set(table, await ids(table));
});

test("preserves installment amount when a card is assigned afterward", async ({ page }) => {
  await page.goto("/");
  await login(page);

  const firstTransactions = await ids("transactions");
  const firstCommitments = await ids("commitments");
  await sendChatMessage(page, "comprei uma geladeira");
  await sendChatMessage(page, "3600 em 10x");
  const firstTransactionId = (await waitForDelta("transactions", firstTransactions, 1))[0]!;
  const firstCommitmentId = (await waitForDelta("commitments", firstCommitments, 1))[0]!;
  const firstBefore = (
    await rows(
      "transactions",
      "id,amount,installment_total,installment_total_amount,payment_method,card_id,commitment_id",
    )
  ).find((row) => row.id === firstTransactionId)!;
  expect(firstBefore).toMatchObject({
    amount: 360,
    installment_total: 10,
    installment_total_amount: 3600,
    commitment_id: firstCommitmentId,
  });

  await sendChatMessage(page, "foi no cartão XP");
  const firstAfter = (
    await rows(
      "transactions",
      "id,amount,installment_total,installment_total_amount,payment_method,card_id,commitment_id",
    )
  ).find((row) => row.id === firstTransactionId)!;
  const firstCommitment = (
    await rows(
      "commitments",
      "id,amount,installment_total,installment_total_amount,payment_method,card_id",
    )
  ).find((row) => row.id === firstCommitmentId)!;
  expect(firstAfter).toMatchObject({
    amount: 360,
    installment_total: 10,
    installment_total_amount: 3600,
    payment_method: "credit_card",
    commitment_id: firstCommitmentId,
  });
  expect(firstCommitment).toMatchObject({
    installment_total: 10,
    installment_total_amount: 3600,
    payment_method: "credit_card",
  });

  const secondTransactions = await ids("transactions");
  const secondCommitments = await ids("commitments");
  await sendChatMessage(page, "comprei um notebook na Amazon, vou pagar em 10 de 520");
  const secondTransactionId = (await waitForDelta("transactions", secondTransactions, 1))[0]!;
  const secondCommitmentId = (await waitForDelta("commitments", secondCommitments, 1))[0]!;
  const second = (
    await rows("transactions", "id,amount,installment_total,installment_total_amount,commitment_id")
  ).find((row) => row.id === secondTransactionId)!;
  expect(second).toMatchObject({
    amount: 520,
    installment_total: 10,
    installment_total_amount: 5200,
    commitment_id: secondCommitmentId,
  });

  const thirdTransactions = await ids("transactions");
  const thirdCommitments = await ids("commitments");
  await sendChatMessage(page, "comprei um carro");
  await sendChatMessage(page, "10000 parcelado em 6 vezes");
  const thirdTransactionId = (await waitForDelta("transactions", thirdTransactions, 1))[0]!;
  const thirdCommitmentId = (await waitForDelta("commitments", thirdCommitments, 1))[0]!;
  const thirdBefore = (
    await rows("transactions", "id,amount,installment_total,installment_total_amount,commitment_id")
  ).find((row) => row.id === thirdTransactionId)!;
  expect(thirdBefore).toMatchObject({
    installment_total: 6,
    installment_total_amount: 10000,
    commitment_id: thirdCommitmentId,
  });
  expect(Number(thirdBefore.amount)).toBeCloseTo(1666.6667, 2);

  await sendChatMessage(page, "a compra do carro foi no cartão XP");
  const thirdAfter = (
    await rows(
      "transactions",
      "id,amount,installment_total,installment_total_amount,payment_method,commitment_id",
    )
  ).find((row) => row.id === thirdTransactionId)!;
  expect(thirdAfter).toMatchObject({
    installment_total: 6,
    installment_total_amount: 10000,
    payment_method: "credit_card",
    commitment_id: thirdCommitmentId,
  });
  expect(Number(thirdAfter.amount)).toBeCloseTo(1666.6667, 2);
});

test.afterAll(async () => {
  for (const table of ["card_settlements", "transactions", "commitments", "chat_messages"]) {
    const created = delta(baseline.get(table)!, await ids(table));
    for (const id of created)
      await rest(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  for (const table of ["transactions", "commitments", "card_settlements", "chat_messages"])
    expect(await ids(table)).toEqual(baseline.get(table));
});
