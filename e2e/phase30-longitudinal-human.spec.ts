import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import {
  authenticateForIsolation,
  canonicalHash,
  readOwnedCards,
  snapshot,
} from "./isolation-foundation";
import { login } from "./helpers";
import { RunOwnership } from "./run-ownership";
import { recordZenPhrase } from "./zen-phrase-log";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.describe.configure({ mode: "serial" });

type Auth = Awaited<ReturnType<typeof authenticateForIsolation>>;
type Row = { id: string; user_id: string; [key: string]: unknown };
type Table =
  | "card_settlements"
  | "transactions"
  | "card_budgets"
  | "commitments"
  | "chat_messages"
  | "push_subscriptions"
  | "notification_preferences"
  | "category_budgets"
  | "goals";

const trackedTables: readonly Table[] = [
  "card_settlements",
  "transactions",
  "card_budgets",
  "commitments",
  "chat_messages",
  "push_subscriptions",
  "notification_preferences",
  "category_budgets",
  "goals",
];

let browserContext: BrowserContext;
let page: Page;
let auth: Auth;
let baseline: Record<string, unknown>;
let baselineHash = "";
let baselineIds = new Map<Table, Set<string>>();
const run = new RunOwnership();
const daySnapshots: Array<Record<string, unknown>> = [];

function config(): { url: string; key: string } {
  const url =
    process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Configuração pública Supabase E2E ausente.");
  return { url: url.replace(/\/$/, ""), key };
}

async function rest<T>(table: string, query = "", init: RequestInit = {}): Promise<T> {
  const { url, key } = config();
  const response = await fetch(`${url}/rest/v1/${table}${query}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) throw new Error(`REST E2E falhou: HTTP ${response.status} em ${table}${query}`);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

async function ids(table: Table): Promise<Set<string>> {
  const rows = await rest<Array<{ id: string }>>(table, "?select=id");
  return new Set(rows.map((row) => row.id));
}

async function rows<T extends Row>(table: string, select: string, query = ""): Promise<T[]> {
  return rest<T[]>(table, `?select=${encodeURIComponent(select)}${query}`);
}

function delta(before: Set<string>, after: Set<string>): string[] {
  return [...after].filter((id) => !before.has(id));
}

async function captureIds(): Promise<Map<Table, Set<string>>> {
  const result = new Map<Table, Set<string>>();
  for (const table of trackedTables) result.set(table, await ids(table));
  return result;
}

function registerDelta(before: Map<Table, Set<string>>, after: Map<Table, Set<string>>): void {
  for (const table of trackedTables) {
    for (const id of delta(before.get(table) ?? new Set(), after.get(table) ?? new Set())) {
      if (!run.pending().some((resource) => resource.table === table && resource.id === id))
        run.record(table, id, auth.userId);
    }
  }
}

async function send(phrase: string): Promise<string> {
  if (!page.url().endsWith("/chat")) await page.goto("/chat");
  const input = page.getByRole("textbox").first();
  await expect(input).toBeVisible();
  const answers = page.getByLabel("Resposta do Zen");
  const beforeAnswers = await answers.allTextContents();
  await input.fill(phrase);
  const responsePromise = page.waitForResponse(
    (response) => response.url().includes("/api/chat") && response.request().method() === "POST",
    { timeout: 30_000 },
  );
  await page.getByLabel("Submit").click();
  const response = await responsePromise;
  console.info(`[CHAT_HTTP] status=${response.status()}`);
  await expect
    .poll(
      async () => {
        const current = await answers.allTextContents();
        return current.length > beforeAnswers.length || current.at(-1) !== beforeAnswers.at(-1);
      },
      { timeout: 30_000 },
    )
    .toBeTruthy();
  const currentAnswers = await answers.allTextContents();
  const latest = answers.nth(Math.max(0, currentAnswers.length - 1));
  await expect(latest).not.toHaveText(/^\s*$/, { timeout: 30_000 });
  recordZenPhrase(phrase);
  return (await latest.innerText()).trim();
}

async function recordExpense(start: string, payment: string, expected: RegExp): Promise<string> {
  const before = await captureIds();
  await expect(send(start)).resolves.toMatch(/como|qual|pag|valor|gasto|registr/i);
  await expect(send(payment)).resolves.toMatch(expected);
  const created = delta(before.get("transactions")!, (await captureIds()).get("transactions")!);
  expect(created).toHaveLength(1);
  return created[0]!;
}

async function checkpoint(day: number, expected: Record<string, unknown>): Promise<void> {
  const transactions = await rows<Row>(
    "transactions",
    "id,user_id,kind,amount,category,description,occurred_at,payment_method,card_id",
  );
  const settlements = await rows<Row>(
    "card_settlements",
    "id,user_id,amount,card_id,billing_due_date",
  );
  const commitments = await rows<Row>(
    "commitments",
    "id,user_id,description,amount,frequency,due_day,commitment_type",
  );
  const goals = await rows<Row>("goals", "id,user_id,title,target_amount,saved_amount");
  const budgets = await rows<Row>(
    "category_budgets",
    "id,user_id,category,limit_amount,period_start",
  );
  for (const collection of [transactions, settlements, commitments, goals, budgets])
    for (const row of collection) expect(row.user_id).toBe(auth.userId);

  const snapshot = {
    day,
    transactions: transactions.map(({ id, kind, amount, category, payment_method, card_id }) => ({
      id,
      kind,
      amount,
      category,
      payment_method,
      card_id,
    })),
    settlements: settlements.map(({ id, amount, card_id, billing_due_date }) => ({
      id,
      amount,
      card_id,
      billing_due_date,
    })),
    commitments: commitments.map(
      ({ id, description, amount, frequency, due_day, commitment_type }) => ({
        id,
        description,
        amount,
        frequency,
        due_day,
        commitment_type,
      }),
    ),
    goals,
    budgets,
    expected,
  };
  daySnapshots.push(snapshot);
  console.info(`[PHASE30_CHECKPOINT] day=${day} ${JSON.stringify(expected)}`);
}

async function assertNoPendingOrDeliveries(): Promise<void> {
  const pending = await rows<Row>("pending_intents", "id,user_id").catch(() => []);
  expect(pending.every((row) => row.user_id === auth.userId)).toBe(true);
  const deliveries = await rows<Row>("notification_deliveries", "id,user_id");
  expect(deliveries).toHaveLength(0);
}

async function transactionTotals(): Promise<{
  income: number;
  expense: number;
  cash: number;
  count: number;
  settlements: number;
}> {
  const transactions = await rows<Row>("transactions", "id,kind,amount,payment_method");
  const baselineTransactionIds = baselineIds.get("transactions") ?? new Set<string>();
  const runTransactions = transactions.filter((row) => !baselineTransactionIds.has(row.id));
  const income = runTransactions
    .filter((row) => row.kind === "income")
    .reduce((sum, row) => sum + Number(row.amount), 0);
  const expenses = runTransactions.filter((row) => row.kind === "expense");
  const expense = expenses.reduce((sum, row) => sum + Number(row.amount), 0);
  const settlementRows = await rows<Row>("card_settlements", "id,amount");
  const settlements = settlementRows.reduce((sum, row) => sum + Number(row.amount), 0);
  const cash =
    income -
    expenses
      .filter((row) => row.payment_method !== "credit_card")
      .reduce((sum, row) => sum + Number(row.amount), 0) -
    settlements;
  return { income, expense, cash, count: transactions.length, settlements };
}

async function waitForDelta(table: Table, before: Set<string>, expected = 1): Promise<string[]> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const created = delta(before, await ids(table));
    if (created.length === expected) return created;
    if (created.length > expected) throw new Error(`${table} delta inesperado: ${created.length}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timeout aguardando ${expected} novo(s) registro(s) em ${table}`);
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  auth = await authenticateForIsolation();
  const cards = await readOwnedCards(auth);
  expect(cards).toHaveLength(3);
  expect(cards.every((card) => card.user_id === auth.userId)).toBe(true);
  baseline = await snapshot(auth);
  baselineHash = canonicalHash(baseline);
  baselineIds = await captureIds();
  browserContext = await browser.newContext();
  page = await browserContext.newPage();
  await page.goto("/");
  await login(page);
  console.info(`PHASE30_RUN_ID=${run.runId}`);
  console.info(`PHASE30_USER_ID_HASH=${canonicalHash({ user_id: auth.userId }).slice(0, 16)}`);
  console.info(`PHASE30_BASELINE_HASH=${baselineHash}`);
});

test("Phase 30 — Dia 1A: entrada e primeiros gastos", async () => {
  const before = await captureIds();
  await expect(send("Recebi 3000 reais de salário em 14 de agosto de 2026")).resolves.toMatch(
    /sal[aá]rio|3\.000|3000/i,
  );
  await recordExpense(
    "Gastei 100 reais no mercado em 14 de agosto de 2026",
    "Pix",
    /mercado|100|pix|registr/i,
  );
  await recordExpense(
    "Gastei 40 reais no almoço em 14 de agosto de 2026",
    "Dinheiro",
    /almoço|almoco|40|dinheiro|registr/i,
  );
  registerDelta(before, await captureIds());
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 1B: saldo, Dashboard e Histórico", async () => {
  await page.goto("/dashboard");
  await expect(page.locator("body")).toContainText(/Dashboard|Resumo|saldo|disponível/i);
  await expect(page.getByText(/2\.860,00|R\$\s?2\.860|2860/i).first()).toBeVisible();
  await page.goto("/historico");
  await expect(page.getByLabel("Buscar no histórico")).toBeVisible();
  const totals = await transactionTotals();
  expect(totals.income).toBe(3000);
  expect(totals.expense).toBe(140);
  expect(totals.cash).toBe(2860);
  expect(totals.count).toBe(3);
  await checkpoint(1, { income: 3000, cashExpenses: 140, cash: 2860, expenses: 2 });
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 2A: débito e Pix", async () => {
  const before = await captureIds();
  await recordExpense(
    "Gastei 60 reais na farmácia em 15 de agosto de 2026",
    "Débito",
    /farmácia|farmacia|60|débito|debito|registr/i,
  );
  await recordExpense(
    "Gastei 120 reais de combustível em 15 de agosto de 2026",
    "Pix",
    /combustível|combustivel|120|pix|registr/i,
  );
  registerDelta(before, await captureIds());
  const totals = await transactionTotals();
  expect(totals.income).toBe(3000);
  expect(totals.expense).toBe(320);
  expect(totals.cash).toBe(2680);
  expect(totals.count).toBe(5);
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 2B: consultas, saldo e histórico", async () => {
  await expect(send("Quanto gastei até agora?")).resolves.toMatch(/gastei|320|valor|total/i);
  await page.goto("/dashboard");
  await expect(page.getByText(/2\.680,00|R\$\s?2\.680|2680/i).first()).toBeVisible();
  await page.goto("/historico");
  await expect(page.getByLabel("Buscar no histórico")).toBeVisible();
  const totals = await transactionTotals();
  expect(totals.income).toBe(3000);
  expect(totals.expense).toBe(320);
  expect(totals.cash).toBe(2680);
  expect(totals.count).toBe(5);
  await checkpoint(2, { income: 3000, cashExpenses: 320, cash: 2680, expenses: 4 });
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 3: compra no crédito", async () => {
  const before = await captureIds();
  await expect(send("Comprei um celular de 300 reais em 16 de agosto de 2026")).resolves.toMatch(
    /como|qual|pag|300|gasto/i,
  );
  await expect(send("Nubank")).resolves.toMatch(/300|Nubank|cartão|cartao|fatura|registr/i);
  registerDelta(before, await captureIds());
  const transactions = await rows<Row>(
    "transactions",
    "id,kind,amount,payment_method,card_id,description,occurred_at",
  );
  const purchase = transactions.find(
    (row) =>
      Number(row.amount) === 300 && row.kind === "expense" && row.payment_method === "credit_card",
  );
  expect(purchase).toBeTruthy();
  expect(purchase?.card_id).toBeTruthy();
  const beforeQuery = await captureIds();
  await expect(send("Quanto vai vir minha fatura do Nubank?")).resolves.toMatch(
    /fatura|300|Nubank|pagamento/i,
  );
  expect(
    delta(beforeQuery.get("transactions")!, (await captureIds()).get("transactions")!),
  ).toHaveLength(0);
  const totals = await transactionTotals();
  expect(totals.cash).toBe(2680);
  expect(totals.expense).toBe(620);
  await page.goto("/orcamentos");
  await expect(page.locator("body")).toContainText(/Nubank|fatura|cartão/i);
  await checkpoint(3, { cash: 2680, creditPurchase: 300, expenseTotal: 620 });
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 4: parcelamento, orçamento e meta", async () => {
  const before = await captureIds();
  await expect(
    send("Comprei uma televisão de 600 reais em 6 parcelas em 17 de agosto de 2026"),
  ).resolves.toMatch(/como|qual|pag|600|parcela|gasto/i);
  await expect(send("Foi no cartão XP")).resolves.toMatch(
    /600|6|parcela|XP|cartão|cartao|registr/i,
  );
  registerDelta(before, await captureIds());
  const installmentRows = await rows<Row>(
    "transactions",
    "id,amount,installment_total,installment_total_amount,payment_method,card_id,commitment_id",
  );
  expect(
    installmentRows.some(
      (row) =>
        Number(row.amount) === 100 &&
        Number(row.installment_total) === 6 &&
        Number(row.installment_total_amount) === 600 &&
        row.payment_method === "credit_card" &&
        Boolean(row.card_id),
    ),
  ).toBe(true);
  await expect(
    send("Defina um orçamento de 500 reais para Mercado em agosto de 2026"),
  ).resolves.toMatch(/orçamento|orcamento|500|Mercado/i);
  await expect(send("Crie uma meta de 1000 reais para as férias longas")).resolves.toMatch(
    /meta|férias|ferias|1000|longas/i,
  );
  await expect(send("Adicione 200 reais na meta férias longas")).resolves.toMatch(
    /meta|200|férias|ferias|longas/i,
  );
  await expect(send("Quanto falta para minha meta férias longas?")).resolves.toMatch(
    /meta|800|falta|férias|ferias|longas/i,
  );
  const goals = await rows<Row>("goals", "id,title,target_amount,saved_amount");
  const phaseGoal = goals.find((row) => /férias longas|ferias longas/i.test(String(row.title)));
  expect(phaseGoal).toMatchObject({ target_amount: 1000, saved_amount: 200 });
  const totals = await transactionTotals();
  expect(totals.cash).toBe(2680);
  const goalBudgets = await rows<Row>("category_budgets", "id,category,limit_amount,period_start");
  expect(
    goalBudgets.some(
      (row) => /mercado/i.test(String(row.category)) && Number(row.limit_amount) === 500,
    ),
  ).toBe(true);
  await page.goto("/metas");
  await expect(page.locator("body")).toContainText(/Férias|Phase30|meta/i);
  await page.goto("/orcamentos");
  await expect(page.locator("body")).toContainText(/Mercado|500|orçamento/i);
  await checkpoint(4, {
    cash: 2680,
    budgetMercado: 500,
    goalTarget: 1000,
    goalSaved: 200,
    installmentTotal: 600,
    currentInstallment: 100,
  });
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 5: conversa, correção e cancelamento", async () => {
  const before = await captureIds();
  await expect(send("Comprei um lanche")).resolves.toMatch(/valor|quanto|gasto|lanche/i);
  const afterPending = await captureIds();
  expect(delta(before.get("transactions")!, afterPending.get("transactions")!)).toHaveLength(0);
  await expect(send("foi 50 reais no Pix")).resolves.toMatch(/50|pix|lanche|registr/i);
  const afterCreate = await captureIds();
  const created = delta(before.get("transactions")!, afterCreate.get("transactions")!);
  expect(created).toHaveLength(1);
  const originalId = created[0]!;
  await expect(send("na verdade foram 45 reais")).resolves.toMatch(/45|corrig|alter|lanche/i);
  const corrected = await rows<Row>("transactions", "id,amount,payment_method,description");
  const correctedRow = corrected.find((row) => row.id === originalId);
  expect(correctedRow).toMatchObject({ id: originalId, amount: 45, payment_method: "pix" });
  expect(corrected.filter((row) => row.id === originalId)).toHaveLength(1);
  await expect(send("Gastei 70 reais sem informar como paguei")).resolves.toMatch(
    /pag|como|meio|70/i,
  );
  await expect(send("Esquece isso")).resolves.toMatch(/cancel|esquec|pend|não|nao/i);
  await page.goto("/historico");
  await expect(page.getByLabel("Buscar no histórico")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/R\$\s?70,00|70 reais/i);
  await page.goto("/chat");
  const finalRows = await rows<Row>("transactions", "id,amount,payment_method");
  expect(finalRows.filter((row) => Number(row.amount) === 70)).toHaveLength(0);
  registerDelta(before, await captureIds());
  const totals = await transactionTotals();
  expect(totals.cash).toBe(2635);
  expect(totals.expense).toBe(765);
  await checkpoint(5, {
    cash: 2635,
    cashExpenses: 365,
    expenseTotal: 765,
    correctedTransactionId: originalId,
    pending: 0,
  });
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 6: pagamento parcial e overpayment", async () => {
  const before = await captureIds();
  const beforeSettlements = await rows<Row>(
    "card_settlements",
    "id,amount,card_id,billing_due_date",
  );
  await expect(send("Quanto está a fatura do Nubank?")).resolves.toMatch(/fatura|Nubank|300|pag/i);
  await expect(send("Paguei 100 reais da fatura do Nubank")).resolves.toMatch(
    /100|fatura|confirma|pag/i,
  );
  await expect(send("sim")).resolves.toMatch(/100|fatura|pag|registr/i);
  const afterPartial = await rows<Row>("card_settlements", "id,amount,card_id,billing_due_date");
  expect(afterPartial.length).toBe(beforeSettlements.length + 1);
  expect(afterPartial.some((row) => Number(row.amount) === 100)).toBe(true);
  const afterPartialTotals = await transactionTotals();
  expect(afterPartialTotals.cash).toBe(2535);
  expect(afterPartialTotals.expense).toBe(765);
  const settlementCountBeforeOverpayment = afterPartial.length;
  await expect(send("Paguei 1000 reais da fatura do Nubank")).resolves.toMatch(
    /não|nao|excede|restante|fatura|bloque|maior/i,
  );
  const afterOverpayment = await rows<Row>(
    "card_settlements",
    "id,amount,card_id,billing_due_date",
  );
  expect(afterOverpayment).toHaveLength(settlementCountBeforeOverpayment);
  const afterOverpaymentTotals = await transactionTotals();
  expect(afterOverpaymentTotals.cash).toBe(2535);
  expect(afterOverpaymentTotals.expense).toBe(765);
  registerDelta(before, await captureIds());
  await checkpoint(6, { cash: 2535, partialSettlement: 100, overpayment: "blocked" });
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 7A: pagar restante e consolidar", async () => {
  const before = await captureIds();
  const beforeSettlements = await rows<Row>(
    "card_settlements",
    "id,amount,card_id,billing_due_date",
  );
  await expect(send("Paguei o restante da fatura do Nubank")).resolves.toMatch(
    /confirma|restante|fatura|pag/i,
  );
  await expect(send("sim")).resolves.toMatch(/pago|registr|fatura|restante|Nubank/i);
  const afterSettlements = await rows<Row>(
    "card_settlements",
    "id,amount,card_id,billing_due_date",
  );
  expect(afterSettlements.length).toBeGreaterThan(beforeSettlements.length);
  const totalPaid = afterSettlements.reduce((sum, row) => sum + Number(row.amount), 0);
  expect(totalPaid).toBeGreaterThanOrEqual(300);
  const afterTotals = await transactionTotals();
  expect(afterTotals.cash).toBe(2335);
  expect(afterTotals.expense).toBe(765);
  registerDelta(before, await captureIds());
  await checkpoint(7, { cash: 2335, paid: totalPaid, remaining: 0 });
  await assertNoPendingOrDeliveries();
});

test("Phase 30 — Dia 7B: meta, recorrência, telas e resumo", async () => {
  const before = await captureIds();
  await expect(send("Adicione 100 reais na meta férias longas")).resolves.toMatch(
    /meta|100|férias|ferias|longas/i,
  );
  await expect(send("Crie uma recorrência de Internet de 80 reais todo dia 15")).resolves.toMatch(
    /recorr|internet|80|15|valor|dia/i,
  );
  const goals = await rows<Row>("goals", "id,title,target_amount,saved_amount");
  const phaseGoal = goals.find((row) => /férias longas|ferias longas/i.test(String(row.title)));
  expect(phaseGoal).toMatchObject({ target_amount: 1000, saved_amount: 300 });
  const commitments = await rows<Row>(
    "commitments",
    "id,description,amount,due_day,frequency,commitment_type",
  );
  expect(
    commitments.some(
      (row) => /internet/i.test(String(row.description)) && Number(row.amount) === 80,
    ),
  ).toBe(true);
  for (const route of ["/dashboard", "/historico", "/cartoes", "/metas", "/agenda"]) {
    await page.goto(route);
    await expect(page.locator("body")).not.toContainText(/Erro interno|falha ao carregar/i);
  }
  await page.goto("/dashboard");
  await expect(page.locator("body")).toContainText(/saldo|resumo|disponível|financeiro/i);
  registerDelta(before, await captureIds());
  await checkpoint(7, { cash: 2335, goalSaved: 300, internetRecurrence: 80, remaining: 0 });
  await assertNoPendingOrDeliveries();
});

test.afterAll(async () => {
  try {
    const after = await snapshot(auth);
    console.info(
      `PHASE30_STATE_ACCUMULATED=${canonicalHash(after) !== baselineHash ? "YES" : "NO"}`,
    );
    registerDelta(baselineIds, await captureIds());
    console.info(`PHASE30_LEDGER_DAYS=${daySnapshots.length}`);
    console.info(`PHASE30_OWNED_RESOURCES=${run.pending().length}`);
    for (const table of trackedTables) {
      for (const resource of run.pending().filter((item) => item.table === table)) {
        await rest(
          resource.table,
          `?id=eq.${encodeURIComponent(resource.id)}&user_id=eq.${encodeURIComponent(resource.userId)}`,
          { method: "DELETE", headers: { Prefer: "return=minimal" } },
        );
        run.markRemoved(resource.runId, resource.table, resource.id, resource.userId);
      }
    }
    const finalSnapshot = await snapshot(auth);
    expect(canonicalHash(finalSnapshot)).toBe(baselineHash);
    const finalIds = await captureIds();
    for (const table of trackedTables) expect(finalIds.get(table)).toEqual(baselineIds.get(table));
    const cards = await readOwnedCards(auth);
    expect(cards).toHaveLength(3);
    const deliveries = await rows<Row>("notification_deliveries", "id,user_id");
    expect(deliveries).toHaveLength(0);
    for (const resource of run.pending())
      run.markRemoved(resource.runId, resource.table, resource.id, resource.userId);
    expect(run.pending()).toHaveLength(0);
    console.info("PHASE30_AFTER_EQUALS_BASELINE=YES");
    console.info("PHASE30_RESIDUE=ZERO");
  } finally {
    await browserContext?.close();
  }
});
