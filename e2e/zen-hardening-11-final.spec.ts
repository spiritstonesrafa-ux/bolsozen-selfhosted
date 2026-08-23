import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

type Row = { id: string; [key: string]: unknown };
type Auth = { accessToken: string };

let auth: Auth;
const baseline = new Map<string, Set<string>>();
const sent: string[] = [];

function localDateOffset(days: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const shifted = new Date(Date.UTC(value("year"), value("month") - 1, value("day") + days));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
}

function config() {
  return { url: process.env.E2E_SUPABASE_URL!, key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY! };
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
  const data = (await response.json()) as { access_token: string };
  return { accessToken: data.access_token };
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

async function send(page: Parameters<typeof login>[0], phrase: string): Promise<string> {
  sent.push(phrase);
  return sendChatMessage(page, phrase);
}

async function waitForDelta(
  table: string,
  before: Set<string>,
  expected: number,
): Promise<string[]> {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const created = delta(before, await ids(table));
    if (created.length === expected) return created;
    if (created.length > expected) throw new Error(`Unexpected ${table} delta: ${created.length}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for ${expected} ${table}`);
}

async function deleteCreated(): Promise<void> {
  for (const table of ["transactions", "commitments", "chat_messages"] as const) {
    for (const id of delta(baseline.get(table)!, await ids(table))) {
      await rest(`${table}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
    }
  }
}

test.beforeAll(async () => {
  auth = await authenticate();
  for (const table of ["transactions", "commitments", "chat_messages"]) {
    baseline.set(table, await ids(table));
  }
});

test("ZEN-HARDENING-11 final human journeys", async ({ page }) => {
  await page.goto("/");
  await login(page);

  const nestedBefore = await ids("transactions");
  await send(page, "Ontem gastei 55 reais na padaria");
  expect(await ids("transactions")).toEqual(nestedBefore);
  await send(page, "cartão");
  expect(await ids("transactions")).toEqual(nestedBefore);
  await send(page, "Nubank");
  const nestedId = (await waitForDelta("transactions", nestedBefore, 1))[0]!;
  const nested = (
    await rows("transactions", "id,amount,category,occurred_at,payment_method,card_id")
  ).find((row) => row.id === nestedId)!;
  expect(nested).toMatchObject({
    amount: 55,
    category: "Alimentação",
    payment_method: "credit_card",
  });
  expect(nested.occurred_at).toBe(localDateOffset(-1));

  const fuelBefore = await ids("transactions");
  await send(page, "Abasteci 50 reais de gasolina");
  expect(await ids("transactions")).toEqual(fuelBefore);
  await send(page, "cartão");
  expect(await ids("transactions")).toEqual(fuelBefore);
  await send(page, "XP");
  const fuelId = (await waitForDelta("transactions", fuelBefore, 1))[0]!;
  const fuel = (await rows("transactions", "id,amount,category,payment_method,card_id")).find(
    (row) => row.id === fuelId,
  )!;
  expect(fuel).toMatchObject({
    amount: 50,
    category: "Combustível",
    payment_method: "credit_card",
  });

  const cancelledBefore = await ids("transactions");
  await send(page, "Gastei 65 reais no restaurante");
  expect(await ids("transactions")).toEqual(cancelledBefore);
  await send(page, "cartão");
  expect(await ids("transactions")).toEqual(cancelledBefore);
  await send(page, "Esquece isso");
  await send(page, "Nubank");
  expect(await ids("transactions")).toEqual(cancelledBefore);

  const carCommitmentsBefore = await ids("commitments");
  const carTransactionsBefore = await ids("transactions");
  await send(page, "Comprei um carro");
  await send(page, "10000 parcelado em 6 vezes");
  const carCommitmentId = (await waitForDelta("commitments", carCommitmentsBefore, 1))[0]!;
  const carTransactionId = (await waitForDelta("transactions", carTransactionsBefore, 1))[0]!;
  const carBefore = (
    await rows(
      "transactions",
      "id,amount,installment_number,installment_total,installment_total_amount,payment_method,card_id,billing_closing_date,billing_due_date,commitment_id",
    )
  ).find((row) => row.id === carTransactionId)!;
  expect(carBefore).toMatchObject({
    amount: expect.closeTo(10000 / 6, 2),
    installment_number: 1,
    installment_total: 6,
    installment_total_amount: 10000,
    payment_method: null,
    card_id: null,
    billing_closing_date: null,
    billing_due_date: null,
    commitment_id: carCommitmentId,
  });
  await send(page, "a compra do carro foi no cartão XP");
  const carCommitment = (
    await rows(
      "commitments",
      "id,amount,installment_total,installment_total_amount,payment_method,card_id",
    )
  ).find((row) => row.id === carCommitmentId)!;
  const carAfter = (
    await rows(
      "transactions",
      "id,amount,installment_number,installment_total,installment_total_amount,payment_method,card_id,billing_closing_date,billing_due_date,commitment_id",
    )
  ).find((row) => row.id === carTransactionId)!;
  expect(carCommitment).toMatchObject({
    amount: expect.closeTo(10000 / 6, 2),
    installment_total: 6,
    installment_total_amount: 10000,
    payment_method: "credit_card",
  });
  expect(carAfter).toMatchObject({
    amount: expect.closeTo(10000 / 6, 2),
    installment_number: 1,
    installment_total: 6,
    installment_total_amount: 10000,
    payment_method: "credit_card",
    card_id: carCommitment.card_id,
    commitment_id: carCommitmentId,
  });
  expect(carAfter.billing_closing_date).toEqual(expect.any(String));
  expect(carAfter.billing_due_date).toEqual(expect.any(String));

  for (const phrase of [
    "Comprei um curso em 7x de 53,88",
    "foi no MP",
    "Comprei o DIO Global em 7x de 53,88",
    "a compra do DIO Global foi no MP",
    "Comprei uma impressora 3D em 15x de 263,83 no MP",
    "Comprei uma TV TCL 75 polegadas em 10x de 445 no cartão XP",
    "Comprei um PS5 em 8x de 360 no Nubank",
  ]) {
    await send(page, phrase);
  }

  const createdCommitments = await rows(
    "commitments",
    "id,description,amount,installment_total,installment_total_amount,payment_method,card_id",
  );
  const created = createdCommitments.filter((row) => !baseline.get("commitments")!.has(row.id));
  expect(created).toHaveLength(6);
  const expectedCommitments = {
    "Carro 10000 parcelado": [10000 / 6, 6, 10000],
    Curso: [53.88, 7, 377.16],
    "DIO Global": [53.88, 7, 377.16],
    "Impressora 3D": [263.83, 15, 3957.45],
    "TV TCL 75 polegadas": [445, 10, 4450],
    PS5: [360, 8, 2880],
  } as const;
  for (const [description, [amount, total, totalAmount]] of Object.entries(expectedCommitments)) {
    const commitment = created.find((row) => String(row.description) === description);
    expect(commitment).toMatchObject({
      amount,
      installment_total: total,
      installment_total_amount: totalAmount,
    });
  }
  const dio = created.find((row) => row.description === "DIO Global")!;
  const course = created.find((row) => row.description === "Curso")!;
  expect(dio).toMatchObject({
    amount: 53.88,
    installment_total: 7,
    installment_total_amount: 377.16,
  });
  expect(course).toMatchObject({
    amount: 53.88,
    installment_total: 7,
    installment_total_amount: 377.16,
  });
  const ps5 = created.find((row) => row.description === "PS5")!;
  expect(ps5).toMatchObject({ amount: 360, installment_total: 8, installment_total_amount: 2880 });

  const createdTransactions = (
    await rows("transactions", "id,amount,commitment_id,description")
  ).filter((row) => !baseline.get("transactions")!.has(row.id));
  expect(createdTransactions).toHaveLength(8);
  expect(createdTransactions.find((row) => row.description === "PS5")).toMatchObject({
    amount: 360,
  });

  await page.goto("/historico");
  await expect(page.getByText("Impressora 3D").first()).toBeVisible();
  await expect(page.getByText("TV TCL 75 polegadas").first()).toBeVisible();
  await expect(page.getByText("PS5").first()).toBeVisible();
  await page.goto("/agenda");
  await expect(page.getByText("Impressora 3D").first()).toBeVisible();
  await expect(page.getByText("TV TCL 75 polegadas").first()).toBeVisible();
  await expect(page.getByText("PS5").first()).toBeVisible();
});

test.afterAll(async () => {
  if (auth) await deleteCreated();
  for (const table of ["transactions", "commitments", "chat_messages"] as const) {
    expect(await ids(table)).toEqual(baseline.get(table));
  }
});

export { sent };
