import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(120_000);

type Auth = { accessToken: string; userId: string };
type Row = { id: string; amount: number; commitment_id: string | null; description: string };
let auth: Auth;
let initialTx = new Set<string>();
let initialCommitments = new Set<string>();
let initialSettlements = new Set<string>();
let initialMessages = new Set<string>();
const createdTx: string[] = [];
const createdCommitments: string[] = [];

const config = () => ({
  url: process.env.E2E_SUPABASE_URL!,
  key: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
});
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
async function ids(table: string) {
  const rows = await rest<Array<{ id: string }>>(`${table}?select=id`);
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
async function waitForDelta(before: Set<string>, amount: number): Promise<Row> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const rows = await rest<Row[]>(
      "transactions?select=id,amount,commitment_id,description&order=created_at.asc",
    );
    const delta = rows.filter((row) => !before.has(row.id));
    if (delta.length === 1) {
      expect(Number(delta[0]!.amount)).toBe(amount);
      return delta[0]!;
    }
    if (delta.length > 1)
      throw new Error("Harness observed more than one transaction for one write.");
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error("Harness did not observe a transaction delta.");
}

test.beforeAll(async () => {
  auth = await authenticate();
  [initialTx, initialCommitments, initialSettlements, initialMessages] = await Promise.all([
    ids("transactions"),
    ids("commitments"),
    ids("card_settlements"),
    ids("chat_messages"),
  ]);
});

test("CARD_EXT harness proof — ALFA BRAVO CHARLIE tracked by delta IDs", async ({ page }) => {
  await page.goto("/");
  await login(page);
  for (const [message, amount, marker] of [
    ["Comprei CARD EXT ALFA café de 11 reais no Nubank", 11, "ALFA"],
    ["Comprei CARD EXT BRAVO café de 12 reais no Nubank", 12, "BRAVO"],
    ["Comprei CARD EXT CHARLIE café de 13 reais no Nubank", 13, "CHARLIE"],
  ] as const) {
    const before = await ids("transactions");
    await sendChatMessage(page, message);
    const transaction = await waitForDelta(before, amount);
    createdTx.push(transaction.id);
    expect(transaction.description).toContain(`CARD EXT ${marker}`);
    if (transaction.commitment_id) createdCommitments.push(transaction.commitment_id);
  }
  expect(new Set(createdTx).size).toBe(3);
  expect(createdCommitments).toHaveLength(0);
});

test.afterAll(async () => {
  for (const id of createdTx)
    await rest(`transactions?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of createdCommitments)
    await rest(`commitments?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  for (const id of await ids("chat_messages"))
    if (!initialMessages.has(id))
      await rest(`chat_messages?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });
  expect(await ids("transactions")).toEqual(initialTx);
  expect(await ids("commitments")).toEqual(initialCommitments);
  expect(await ids("card_settlements")).toEqual(initialSettlements);
});
