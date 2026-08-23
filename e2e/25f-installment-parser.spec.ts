import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(120_000);

type Auth = { accessToken: string; userId: string };
type Row = { id: string; [key: string]: unknown };

let auth: Auth;
let initialTransactions = new Set<string>();
let initialCommitments = new Set<string>();
let initialSettlements = new Set<string>();
let initialMessages = new Set<string>();

function config() {
  return {
    url: process.env.E2E_SUPABASE_URL!,
    key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
  };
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

test.beforeAll(async () => {
  auth = await authenticate();
  [initialTransactions, initialCommitments, initialSettlements, initialMessages] =
    await Promise.all([
      ids("transactions"),
      ids("commitments"),
      ids("card_settlements"),
      ids("chat_messages"),
    ]);
});

test("25F bugfix — natural installment purchase with reais and free description", async ({
  page,
}) => {
  const marker = `AUTO25F_FIX_${Date.now()}`;
  await page.goto("/");
  await login(page);
  const reply = await sendChatMessage(
    page,
    `Comprei ${marker} teste de 90 reais em 3 vezes no Nubank`,
  );
  expect(reply).toMatch(/parcelamento.*90,00.*3 parcelas|primeira parcela/i);

  const transactions = await rest<Row[]>(
    "transactions?select=id,amount,commitment_id,payment_method,billing_closing_date,billing_due_date,description&order=created_at.asc",
  );
  const createdTransactions = transactions.filter((row) => !initialTransactions.has(row.id));
  expect(createdTransactions).toHaveLength(1);
  expect(createdTransactions[0]).toMatchObject({
    amount: 30,
    payment_method: "credit_card",
    billing_closing_date: "2026-09-13",
    billing_due_date: "2026-09-25",
  });
  expect(String(createdTransactions[0]!.description)).toMatch(/AUTO.*teste/i);
  expect(String(createdTransactions[0]!.description)).not.toMatch(/Nubank|cart[aã]o|3 vezes/i);
  expect(createdTransactions[0]!.commitment_id).toEqual(expect.any(String));

  const commitments = await rest<Row[]>(
    "commitments?select=id,description,installment_total,installment_current&order=created_at.asc",
  );
  const createdCommitments = commitments.filter((row) => !initialCommitments.has(row.id));
  expect(createdCommitments).toHaveLength(1);
  expect(createdCommitments[0]).toMatchObject({ installment_total: 3, installment_current: 2 });

  const generic = await sendChatMessage(page, "Quanto vai vir minha fatura do Nubank?");
  expect(generic).toMatch(/25\/09\/2026/);
  expect(generic).toMatch(/30,00/);
  const explicit = await sendChatMessage(page, "Quanto vai vir na fatura do Nubank de setembro?");
  expect(explicit).toMatch(/25\/09\/2026/);
  expect(explicit).toMatch(/30,00/);

  const beforePartial = await ids("card_settlements");
  const partial = await sendChatMessage(page, "Paguei 100 reais da fatura do Nubank");
  expect(partial).toMatch(/saldo restante|pagamento integral/i);
  expect(await ids("card_settlements")).toEqual(beforePartial);

  const proposal = await sendChatMessage(page, "Paguei a fatura do Nubank");
  expect(proposal).toMatch(/saldo restante|pagamento integral/i);
  expect(await ids("card_settlements")).toEqual(beforePartial);
  const confirmation = await sendChatMessage(page, "sim");
  expect(confirmation).toMatch(/registrei.*pagamento|pagamento.*registrado|saldo restante/i);
  const settlements = await rest<Row[]>(
    "card_settlements?select=id,amount,billing_due_date&order=created_at.asc",
  );
  const createdSettlements = settlements.filter((row) => !initialSettlements.has(row.id));
  expect(createdSettlements).toHaveLength(1);
  expect(createdSettlements[0]).toMatchObject({ amount: 30, billing_due_date: "2026-09-25" });

  const retry = await sendChatMessage(page, "Paguei a fatura do Nubank");
  expect(retry).toMatch(/já está registrado|já foi registrado|já está paga/i);
  expect(await ids("card_settlements")).toEqual(new Set(settlements.map((row) => row.id)));
  const status = await sendChatMessage(page, "Minha fatura do Nubank está paga?");
  expect(status).toMatch(/pagamento registrado|paga/i);
  const paidAmount = await sendChatMessage(page, "Quanto paguei da fatura do Nubank?");
  expect(paidAmount).toMatch(/30,00/);

  await page.goto("/dashboard");
  await expect(page.getByText("Despesas hoje").first()).toBeVisible();
  await page.goto("/historico");
  await expect(page.getByText(/Pagamento de fatura/i).first()).toBeVisible();
  await page.goto("/agenda");
  await expect(page.getByText(/faltam 2 parcelas/i).first()).toBeVisible();
});

test.afterAll(async () => {
  for (const id of await ids("card_settlements"))
    if (!initialSettlements.has(id))
      await rest(`card_settlements?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of await ids("transactions"))
    if (!initialTransactions.has(id))
      await rest(`transactions?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of await ids("commitments"))
    if (!initialCommitments.has(id))
      await rest(`commitments?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of await ids("chat_messages"))
    if (!initialMessages.has(id))
      await rest(`chat_messages?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  expect(await ids("transactions")).toEqual(initialTransactions);
  expect(await ids("commitments")).toEqual(initialCommitments);
  expect(await ids("card_settlements")).toEqual(initialSettlements);
});
