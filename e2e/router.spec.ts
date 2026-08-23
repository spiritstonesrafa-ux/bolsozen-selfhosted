import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import {
  deleteOwnedE2ERows,
  login,
  openAgenda,
  openHistory,
  ownedRowsSince,
  readE2ERows,
  seedAnalyticsScenario,
  sendChatMessage,
  snapshotE2ERowIds,
} from "./helpers";

const ready = hasE2ECredentials();
test.skip(
  !ready,
  "Defina E2E_TEST_EMAIL e E2E_TEST_PASSWORD em .env.e2e.local para executar E2E autenticado.",
);
test.describe.configure({ mode: "serial" });

const protectedBaselineTransactionId = "286427e0-5cc4-4b8b-a5b5-3f07fa3d1d83";
let ownedRows: Record<string, string[]> = {};
let baselineChatMessageIds: string[] = [];
let chatCleanupRequired = false;

type ProtectedBaselineTransaction = {
  id: string;
  description: string;
  amount: number;
  occurred_at: string;
  created_at: string;
  kind: string;
  category: string;
  payment_method: string;
};

async function readProtectedBaseline(): Promise<ProtectedBaselineTransaction | undefined> {
  return (
    await readE2ERows<ProtectedBaselineTransaction>(
      "transactions",
      "id,description,amount,occurred_at,created_at,kind,category,payment_method",
    )
  ).find((row) => row.id === protectedBaselineTransactionId);
}

function localDateOffset(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

async function completeExpense(
  page: Parameters<typeof sendChatMessage>[0],
  phrase: string,
  amount: number,
): Promise<string> {
  const beforeClarification = await snapshotE2ERowIds(["transactions"]);
  await expect(sendChatMessage(page, phrase)).resolves.toMatch(/como você pagou|como voce pagou/i);
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeClarification);
  const beforeWrite = await snapshotE2ERowIds(["transactions"]);
  await expect(sendChatMessage(page, "Pix")).resolves.toMatch(
    new RegExp(`R\\$\\s?${amount.toFixed(2).replace(".", ",")}`),
  );
  const created = claimOwnedRows(await ownedRowsSince(beforeWrite, ["transactions"]));
  expect(created.transactions).toHaveLength(1);
  const transaction = (
    await readE2ERows<{ id: string; amount: number; kind: string; payment_method: string }>(
      "transactions",
      "id,amount,kind,payment_method",
    )
  ).find((row) => row.id === created.transactions[0]);
  expect(transaction).toMatchObject({ amount, kind: "expense", payment_method: "pix" });
  return created.transactions[0];
}

function claimOwnedRows(rows: Record<string, string[]>): Record<string, string[]> {
  for (const [table, ids] of Object.entries(rows)) {
    ownedRows[table] = [...new Set([...(ownedRows[table] ?? []), ...ids])];
  }
  return rows;
}

test.beforeEach(async ({ page }) => {
  await login(page);
  ownedRows = {};
  chatCleanupRequired = false;
});

test.afterEach(async () => {
  if (chatCleanupRequired) {
    const currentChatMessageIds = (await snapshotE2ERowIds(["chat_messages"])).chat_messages;
    ownedRows.chat_messages = currentChatMessageIds.filter(
      (id) => !baselineChatMessageIds.includes(id),
    );
  }
  await deleteOwnedE2ERows(ownedRows);
  if (chatCleanupRequired)
    expect(await snapshotE2ERowIds(["chat_messages"])).toEqual({
      chat_messages: baselineChatMessageIds,
    });
});

async function prepareAnalyticsScenario(
  page: Parameters<typeof sendChatMessage>[0],
  includeIncome: boolean,
): Promise<void> {
  await completeExpense(page, "Gastei 100 reais no mercado hoje", 100);
  await completeExpense(page, "Gastei 200 reais no supermercado hoje", 200);
  await completeExpense(page, "Gastei 80 reais no restaurante hoje", 80);
  if (includeIncome) {
    const beforeIncome = await snapshotE2ERowIds(["transactions"]);
    await expect(sendChatMessage(page, "Recebi 2500 reais de salario hoje")).resolves.toMatch(
      /Sal[aá]rio/i,
    );
    const incomeCreated = claimOwnedRows(await ownedRowsSince(beforeIncome, ["transactions"]));
    expect(incomeCreated.transactions).toHaveLength(1);
    const income = (
      await readE2ERows<{ id: string; amount: number; kind: string }>(
        "transactions",
        "id,amount,kind",
      )
    ).find((row) => row.id === incomeCreated.transactions[0]);
    expect(income).toMatchObject({ amount: 2500, kind: "income" });
  }
}

test("Fase 12: consultas avancadas por categoria e periodo", async ({ page }) => {
  const financialTables = ["transactions", "commitments", "card_settlements"] as const;
  await prepareAnalyticsScenario(page, false);

  const beforeQuery = await snapshotE2ERowIds(financialTables);
  await expect(sendChatMessage(page, "Quanto gastei com mercado este mes?")).resolves.toMatch(
    /R\$\s?300,00/i,
  );
  expect(await snapshotE2ERowIds(financialTables)).toEqual(beforeQuery);
  await expect(sendChatMessage(page, "Qual foi meu maior gasto este mes?")).resolves.toMatch(
    /R\$\s?200,00.*Mercado/i,
  );
});

test("Fase 12C: consulta de receitas permanece determinística", async ({ page }) => {
  await prepareAnalyticsScenario(page, true);
  await expect(sendChatMessage(page, "Quanto recebi de salario este mes?")).resolves.toMatch(
    /R\$\s?2\.500,00/i,
  );
});

test("Fase 12A: breakdown de categorias permanece determinístico", async ({ page }) => {
  const financialTables = ["transactions", "commitments", "card_settlements"] as const;
  await prepareAnalyticsScenario(page, false);
  const beforeQueries = await snapshotE2ERowIds(financialTables);
  await expect(
    sendChatMessage(page, "Em qual categoria eu mais gastei este mes?"),
  ).resolves.toMatch(/Mercado.*R\$\s?300,00/i);
  await expect(sendChatMessage(page, "Quanto gastei por categoria este mes?")).resolves.toMatch(
    /Mercado.*R\$\s?300,00.*Alimenta|Alimenta.*R\$\s?80,00/i,
  );
  expect(await snapshotE2ERowIds(financialTables)).toEqual(beforeQueries);
});

test("Fase 12B: categoria desconhecida retorna resposta determinística", async ({ page }) => {
  const financialTables = [
    "transactions",
    "commitments",
    "card_settlements",
    "category_budgets",
    "card_budgets",
    "goals",
  ] as const;
  const before = await snapshotE2ERowIds([...financialTables, "chat_messages"]);
  baselineChatMessageIds = before.chat_messages;
  chatCleanupRequired = true;
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requestFailures: string[] = [];
  let httpStatus: number | null = null;
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.name));
  page.on("requestfailed", (request) => {
    if (request.url().includes("/api/chat")) requestFailures.push(request.url());
  });
  page.on("response", (response) => {
    if (response.url().includes("/api/chat") && response.request().method() === "POST")
      httpStatus = response.status();
  });

  const reply = await sendChatMessage(page, "Quanto gastei com viagem mes passado?");
  const assistant = page.getByLabel("Resposta do Zen");
  const users = page.getByLabel("Sua mensagem");
  const responseText = await assistant.last().innerText();
  const ownedChatMessages = await ownedRowsSince(before, ["chat_messages"]);

  expect(reply).toMatch(/Não reconheci a categoria/i);
  expect(reply).toMatch(/viagem/i);
  expect(reply).toMatch(/Mercado|Alimentação|Transporte|Salário/i);
  await expect(assistant.last()).toBeVisible();
  await expect(users.last()).toContainText("Quanto gastei com viagem mes passado?");
  expect(responseText).toMatch(/Não reconheci a categoria/i);
  expect(httpStatus).toBe(200);
  await expect(page.getByLabel("Mensagem para o Zen")).toBeEnabled();
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  expect(requestFailures).toEqual([]);
  expect(ownedChatMessages.chat_messages).toHaveLength(2);

  for (const table of financialTables) {
    expect(await snapshotE2ERowIds([table])).toEqual({ [table]: before[table] });
  }
  ownedRows = ownedChatMessages;
});
test("Fase 11: despesas e receitas com datas naturais persistem", async ({ page }) => {
  const beforeClarification = await snapshotE2ERowIds(["transactions"]);
  await expect(sendChatMessage(page, "Gastei 30 reais ontem no mercado")).resolves.toMatch(
    /como você pagou|como voce pagou/i,
  );
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeClarification);
  const beforeWrite = await snapshotE2ERowIds(["transactions"]);
  await expect(sendChatMessage(page, "Pix")).resolves.toMatch(/R\$\s?30,00/i);
  const created = claimOwnedRows(await ownedRowsSince(beforeWrite, ["transactions"]));
  expect(created.transactions).toHaveLength(1);
  const firstExpense = (
    await readE2ERows<{ id: string; amount: number; kind: string; occurred_at: string }>(
      "transactions",
      "id,amount,kind,occurred_at",
    )
  ).find((row) => row.id === created.transactions[0]);
  expect(firstExpense).toMatchObject({ amount: 30, kind: "expense" });
  await openHistory(page);
  await expect(page.getByText(/Mercado/i).last()).toBeVisible();
  await expect(page.getByText(/R\$\s?30,00/i).last()).toBeVisible();

  await expect(sendChatMessage(page, "Gastei 54 reais hoje no restaurante")).resolves.toMatch(
    /como você pagou|como voce pagou/i,
  );
  const beforeRestaurant = await snapshotE2ERowIds(["transactions"]);
  await expect(sendChatMessage(page, "Pix")).resolves.toMatch(/R\$\s?54,00/i);
  const restaurantCreated = claimOwnedRows(
    await ownedRowsSince(beforeRestaurant, ["transactions"]),
  );
  expect(restaurantCreated.transactions).toHaveLength(1);
  const beforeSalary = await snapshotE2ERowIds(["transactions"]);
  await expect(sendChatMessage(page, "Recebi 1500 reais de sal\u00e1rio ontem")).resolves.toMatch(
    /Sal\u00e1rio/i,
  );
  const salaryCreated = claimOwnedRows(await ownedRowsSince(beforeSalary, ["transactions"]));
  expect(salaryCreated.transactions).toHaveLength(1);
  const salary = (
    await readE2ERows<{ id: string; amount: number; kind: string; occurred_at: string }>(
      "transactions",
      "id,amount,kind,occurred_at",
    )
  ).find((row) => row.id === salaryCreated.transactions[0]);
  expect(salary).toMatchObject({
    amount: 1500,
    kind: "income",
    occurred_at: localDateOffset(-1),
  });

  const beforeOtherIncome = await snapshotE2ERowIds(["transactions"]);
  await expect(sendChatMessage(page, "Recebi 200 reais hoje")).resolves.toMatch(/Outros/i);
  const otherIncomeCreated = claimOwnedRows(
    await ownedRowsSince(beforeOtherIncome, ["transactions"]),
  );
  expect(otherIncomeCreated.transactions).toHaveLength(1);
  const otherIncome = (
    await readE2ERows<{ id: string; amount: number; kind: string; occurred_at: string }>(
      "transactions",
      "id,amount,kind,occurred_at",
    )
  ).find((row) => row.id === otherIncomeCreated.transactions[0]);
  expect(otherIncome).toMatchObject({
    amount: 200,
    kind: "income",
    occurred_at: localDateOffset(0),
  });
  await openHistory(page);
  await expect(page.getByText(/R\$\s?1\.500,00/i).last()).toBeVisible();
  await expect(page.getByText(/R\$\s?200,00/i).last()).toBeVisible();
});

test("Fase 11: recorrï¿½ncias preservam valor, nome e dia", async ({ page }) => {
  await expect(sendChatMessage(page, "Netflix 39 todo m\u00eas no dia 5")).resolves.toMatch(
    /R\$\s?39,00|Criei.*recorr\u00eancia|j\u00e1 estava cadastrada/i,
  );
  await expect(sendChatMessage(page, "Academia 90 por m\u00eas dia 15")).resolves.toMatch(
    /R\$\s?90,00|Criei.*recorr\u00eancia|j\u00e1 estava cadastrada/i,
  );
  await openAgenda(page);
  const netflix = page.locator("li").filter({ hasText: "Netflix" }).last();
  await expect(netflix).toContainText(/R\$\s?39,00/i);
  await expect(netflix).toContainText(/Dia 5/i);
  const academia = page.locator("li").filter({ hasText: "Academia" }).last();
  await expect(academia).toContainText(/R\$\s?90,00/i);
  await expect(academia).toContainText(/Dia 15/i);
});

test("Fase 11: segunda-feira e data ambï¿½gua sï¿½o tratados com seguranï¿½a", async ({ page }) => {
  await expect(sendChatMessage(page, "Gastei 20 reais segunda-feira no lanche")).resolves.toMatch(
    /R\$\s?20,00/i,
  );
  const reply = await sendChatMessage(page, "Gastei 50 reais no come\u00e7o do m\u00eas");
  expect(reply).toMatch(/data.*seguran\u00e7a|informe a data/i);
  await openHistory(page);
  await expect(page.getByText(/R\$\s?50,00/i)).toHaveCount(0);
});

test("Fase 11: consultas mensais respondem sem fallback de IA", async ({ page }) => {
  for (const message of [
    "Quanto gastei este m\u00eas?",
    "Quanto gastei m\u00eas passado?",
    "Quanto entrou este m\u00eas?",
    "Qual meu saldo este m\u00eas?",
    "Quais minhas recorr\u00eancias?",
    "Quanto gasto com recorr\u00eancias?",
    "Quanto tenho comprometido este m\u00eas?",
  ]) {
    const reply = await sendChatMessage(page, message);
    expect(reply).not.toMatch(/anï¿½lise por IA estï¿½ desativada/i);
    expect(reply).not.toEqual("");
  }
});

test("Agenda: desativar recorrï¿½ncia preserva o histï¿½rico e permite recriaï¿½ï¿½o", async ({
  page,
}) => {
  await expect(sendChatMessage(page, "Spotify 25 todo m\u00eas no dia 8")).resolves.toMatch(
    /R\$\s?25,00|Criei.*recorr\u00eancia|j\u00e1 estava cadastrada/i,
  );
  await openAgenda(page);
  const spotify = page.locator("li").filter({ hasText: "Spotify" }).last();
  await expect(spotify).toContainText(/R\$\s?25,00/i);
  await spotify.getByRole("button", { name: /Excluir recorr\u00eancia Spotify/i }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(/transa\u00e7\u00f5es.*hist\u00f3rico/i);
  await dialog.getByRole("button", { name: /Excluir recorr\u00eancia/i }).click();
  await expect(page.locator("li").filter({ hasText: "Spotify" })).toHaveCount(0);
  await page.reload();
  await expect(page.locator("li").filter({ hasText: "Spotify" })).toHaveCount(0);
  await expect(sendChatMessage(page, "Spotify 25 todo m\u00eas no dia 8")).resolves.toMatch(
    /R\$\s?25,00|Criei.*recorr\u00eancia|j\u00e1 estava cadastrada/i,
  );
});
test("Fase 13A: edita valor por referência sem duplicar", async ({ page }) => {
  const transactionId = await completeExpense(page, "Gastei 42 reais ontem no mercado", 42);
  const beforeEditIds = await snapshotE2ERowIds(["transactions"]);
  const beforeEdit = (
    await readE2ERows<{
      id: string;
      amount: number;
      kind: string;
      occurred_at: string;
      payment_method: string;
    }>("transactions", "id,amount,kind,occurred_at,payment_method")
  ).find((row) => row.id === transactionId);
  expect(beforeEdit).toMatchObject({
    id: transactionId,
    amount: 42,
    kind: "expense",
    occurred_at: localDateOffset(-1),
    payment_method: "pix",
  });
  const reply = await sendChatMessage(page, "O mercado de ontem foi 47, não 42");
  expect(reply).toMatch(/atualizei|sucesso/i);
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeEditIds);
  const afterEdit = (
    await readE2ERows<{
      id: string;
      amount: number;
      kind: string;
      occurred_at: string;
      payment_method: string;
    }>("transactions", "id,amount,kind,occurred_at,payment_method")
  ).filter((row) => row.id === transactionId);
  expect(afterEdit).toHaveLength(1);
  expect(afterEdit[0]).toMatchObject({
    id: transactionId,
    amount: 47,
    kind: "expense",
    occurred_at: localDateOffset(-1),
    payment_method: "pix",
  });
  await openHistory(page);
  await expect(page.getByText(/R\$\s?47,00/i).last()).toBeVisible();
});

test("Fase 13B: edita categoria do último gasto", async ({ page }) => {
  const protectedBaselineBefore = await readProtectedBaseline();
  const transactionId = await completeExpense(page, "Gastei 60 reais hoje no mercado", 60);
  const beforeEditIds = await snapshotE2ERowIds(["transactions"]);
  const beforeEdit = (
    await readE2ERows<{
      id: string;
      amount: number;
      category: string;
      kind: string;
      payment_method: string;
    }>("transactions", "id,amount,category,kind,payment_method")
  ).find((row) => row.id === transactionId);
  expect(beforeEdit).toMatchObject({
    id: transactionId,
    amount: 60,
    category: "Mercado",
    kind: "expense",
    payment_method: "pix",
  });
  const eligibleExpenses = await readE2ERows<{
    id: string;
    occurred_at: string;
    created_at: string;
    kind: string;
  }>("transactions", "id,occurred_at,created_at,kind");
  eligibleExpenses.sort(
    (left, right) =>
      right.occurred_at.localeCompare(left.occurred_at) ||
      right.created_at.localeCompare(left.created_at),
  );
  expect(eligibleExpenses.find((row) => row.kind === "expense")?.id).toBe(transactionId);
  console.info(`PHASE26F_EDIT_ID=${transactionId}`);
  const reply = await sendChatMessage(page, "Troca meu último gasto para Alimentação");
  expect(reply).toMatch(/alterei|atualizei|sucesso/i);
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeEditIds);
  const afterEdit = (
    await readE2ERows<{
      id: string;
      amount: number;
      category: string;
      kind: string;
      payment_method: string;
    }>("transactions", "id,amount,category,kind,payment_method")
  ).filter((row) => row.id === transactionId);
  expect(afterEdit).toHaveLength(1);
  expect(afterEdit[0]).toMatchObject({
    id: transactionId,
    amount: 60,
    category: "Alimentação",
    kind: "expense",
    payment_method: "pix",
  });
  if (protectedBaselineBefore)
    expect(await readProtectedBaseline()).toEqual(protectedBaselineBefore);
  await openHistory(page);
  await expect(page.getByText(/Alimenta[cç][aã]o/i).last()).toBeVisible();
});

test("Fase 13C: edita descrição do último gasto", async ({ page }) => {
  const transactionId = await completeExpense(page, "Gastei 70 reais hoje no mercado", 70);
  const beforeEditIds = await snapshotE2ERowIds(["transactions"]);
  const reply = await sendChatMessage(page, "Muda a descrição para almoço");
  expect(reply).toMatch(/atualizei|sucesso/i);
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeEditIds);
  const afterEdit = (
    await readE2ERows<{
      id: string;
      amount: number;
      description: string;
      kind: string;
      payment_method: string;
    }>("transactions", "id,amount,description,kind,payment_method")
  ).filter((row) => row.id === transactionId);
  expect(afterEdit).toHaveLength(1);
  expect(afterEdit[0]).toMatchObject({
    id: transactionId,
    amount: 70,
    description: "almoço",
    kind: "expense",
    payment_method: "pix",
  });
  await openHistory(page);
  await expect(page.getByText(/almo[cç]o/i).last()).toBeVisible();
});

test("Fase 13D: não edita referência ambígua", async ({ page }) => {
  await completeExpense(page, "Gastei 31 reais hoje no mercado", 31);
  await completeExpense(page, "Gastei 32 reais hoje no mercado", 32);
  const reply = await sendChatMessage(page, "Corrige o mercado de hoje");
  expect(reply).toMatch(/mais de um|informe o valor|qual deseja alterar/i);
});

test("Fase 14C-A: cria, contribui e consulta meta", async ({ page }) => {
  const beforeGoals = await snapshotE2ERowIds(["goals"]);
  await expect(
    sendChatMessage(page, "Crie uma meta de 1000 reais para f\u00e9rias"),
  ).resolves.toMatch(/Criei.*R\$\s?1\.000,00/i);
  const createdGoals = claimOwnedRows(await ownedRowsSince(beforeGoals, ["goals"]));
  expect(createdGoals.goals).toHaveLength(1);
  await expect(sendChatMessage(page, "Adicione 200 reais na meta de f\u00e9rias")).resolves.toMatch(
    /R\$\s?200,00/i,
  );
  await expect(
    sendChatMessage(page, "Quanto falta para minha meta de f\u00e9rias?"),
  ).resolves.toMatch(/R\$\s?800,00/i);
  const progress = await sendChatMessage(page, "Quanto j\u00e1 juntei para f\u00e9rias?");
  expect(progress).toMatch(/R\$\s?200,00.*R\$\s?1\.000,00|20%/i);
  await page.goto("/metas");
  const goal = page
    .locator("li")
    .filter({ hasText: /f\u00e9rias/i })
    .last();
  await expect(goal).toContainText(/R\$\s?200,00/);
  await expect(goal).toContainText(/R\$\s?1\.000,00/);
  await expect(goal).toContainText(/20%/);
});

test("Fase 14C-B: retirada segura e altera\u00e7\u00e3o de objetivo", async ({ page }) => {
  const beforeGoals = await snapshotE2ERowIds(["goals"]);
  await expect(
    sendChatMessage(page, "Crie uma meta de 1000 reais para f\u00e9rias"),
  ).resolves.toMatch(/Criei.*R\$\s?1\.000,00/i);
  const createdGoals = claimOwnedRows(await ownedRowsSince(beforeGoals, ["goals"]));
  expect(createdGoals.goals).toHaveLength(1);
  await expect(sendChatMessage(page, "Adicione 200 reais na meta de f\u00e9rias")).resolves.toMatch(
    /R\$\s?200,00/i,
  );
  await expect(sendChatMessage(page, "Retire 50 reais da meta de f\u00e9rias")).resolves.toMatch(
    /R\$\s?150,00/i,
  );
  await expect(sendChatMessage(page, "Retire 500 reais da meta de f\u00e9rias")).resolves.toMatch(
    /apenas.*R\$\s?150,00|saldo insuficiente/i,
  );
  await expect(
    sendChatMessage(page, "Mude a meta de f\u00e9rias para 1500 reais"),
  ).resolves.toMatch(/R\$\s?1\.500,00/i);
  await page.goto("/metas");
  const goal = page
    .locator("li")
    .filter({ hasText: /f\u00e9rias/i })
    .last();
  await expect(goal).toContainText(/R\$\s?150,00/);
  await expect(goal).toContainText(/R\$\s?1\.500,00/);
});

test("Fase 14C-C: m\u00faltiplas metas, closest, listagem e conclus\u00e3o", async ({ page }) => {
  const beforeGoals = await snapshotE2ERowIds(["goals"]);
  await expect(
    sendChatMessage(page, "Crie uma meta de 1000 reais para f\u00e9rias"),
  ).resolves.toMatch(/Criei.*R\$\s?1\.000,00/i);
  const vacationGoal = claimOwnedRows(await ownedRowsSince(beforeGoals, ["goals"]));
  expect(vacationGoal.goals).toHaveLength(1);
  const beforeCourseGoal = await snapshotE2ERowIds(["goals"]);
  await expect(sendChatMessage(page, "Adicione 200 reais na meta de f\u00e9rias")).resolves.toMatch(
    /R\$\s?200,00/i,
  );
  await expect(sendChatMessage(page, "Crie uma meta de 500 reais para curso")).resolves.toMatch(
    /R\$\s?500,00/i,
  );
  const courseGoal = claimOwnedRows(await ownedRowsSince(beforeCourseGoal, ["goals"]));
  expect(courseGoal.goals).toHaveLength(1);
  await expect(sendChatMessage(page, "Adicione 400 reais na meta de curso")).resolves.toMatch(
    /R\$\s?400,00/i,
  );
  await expect(
    sendChatMessage(page, "Qual meta est\u00e1 mais perto de ser conclu\u00edda?"),
  ).resolves.toMatch(/Curso.*80%|80%.*Curso/i);
  const listed = await sendChatMessage(page, "Quais s\u00e3o minhas metas?");
  expect(listed).toMatch(/f\u00e9rias/i);
  expect(listed).toMatch(/curso/i);
  await expect(sendChatMessage(page, "Conclua minha meta de curso")).resolves.toMatch(
    /Curso.*conclu\u00edda/i,
  );
  await page.goto("/metas");
  const course = page.locator("li").filter({ hasText: /curso/i }).last();
  await expect(course).toContainText(/Conquistada|conclu\u00edda/i);
  await expect(
    sendChatMessage(page, "Qual meta est\u00e1 mais perto de ser conclu\u00edda?"),
  ).resolves.not.toMatch(/Curso.*80%|80%.*Curso/i);
});

test("Fase 14C-D: inexistente, ambiguidade e prazo n\u00e3o suportado", async ({ page }) => {
  const beforeGoals = await snapshotE2ERowIds(["goals"]);
  await expect(
    sendChatMessage(page, "Crie uma meta de 1000 reais para f\u00e9rias"),
  ).resolves.toMatch(/Criei.*R\$\s?1\.000,00/i);
  const vacationGoal = claimOwnedRows(await ownedRowsSince(beforeGoals, ["goals"]));
  expect(vacationGoal.goals).toHaveLength(1);
  await expect(sendChatMessage(page, "Quanto falta para minha meta de carro?")).resolves.toMatch(
    /N\u00e3o encontrei.*carro/i,
  );
  const beforeEuropeGoal = await snapshotE2ERowIds(["goals"]);
  await expect(
    sendChatMessage(page, "Crie uma meta de 1000 reais para viagem Europa"),
  ).resolves.toMatch(/R\$\s?1\.000,00/i);
  const europeGoal = claimOwnedRows(await ownedRowsSince(beforeEuropeGoal, ["goals"]));
  expect(europeGoal.goals).toHaveLength(1);
  const beforeNordesteGoal = await snapshotE2ERowIds(["goals"]);
  await expect(
    sendChatMessage(page, "Crie uma meta de 800 reais para viagem Nordeste"),
  ).resolves.toMatch(/R\$\s?800,00/i);
  const nordesteGoal = claimOwnedRows(await ownedRowsSince(beforeNordesteGoal, ["goals"]));
  expect(nordesteGoal.goals).toHaveLength(1);
  const ambiguous = await sendChatMessage(page, "Quanto falta para minha meta de viagem?");
  expect(ambiguous).toMatch(/mais de uma|Viagem Europa|Viagem Nordeste/i);
  const deadline = await sendChatMessage(
    page,
    "Quanto preciso guardar por m\u00eas para minha meta de f\u00e9rias at\u00e9 dezembro?",
  );
  expect(deadline).toMatch(/n\u00e3o armazena prazo|prazo.*suport|proje\u00e7\u00e3o/i);
  await page.goto("/metas");
  await expect(page.getByText(/dezembro/i)).toHaveCount(0);
});

test("Fase 15A: cria e edita valor de recorrencia", async ({ page }) => {
  await expect(sendChatMessage(page, "Netflix 39 todo m\u00eas no dia 5")).resolves.toMatch(
    /Criei uma recorr\u00eancia|Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  await expect(sendChatMessage(page, "Mude Netflix para 45 reais")).resolves.toMatch(
    /Atualizei Netflix.*R\$\s?39,00.*R\$\s?45,00/i,
  );
  await page.goto("/agenda");
  await expect(page.getByText(/Netflix/i).last()).toBeVisible();
  await expect(page.getByText(/R\$\s?45,00/).last()).toBeVisible();
  await expect(page.getByText(/Dia 5/i).last()).toBeVisible();
});

test("Fase 15B: edita dia sem criar nova recorrencia", async ({ page }) => {
  await expect(sendChatMessage(page, "Internet 120 todo m\u00eas no dia 10")).resolves.toMatch(
    /Criei uma recorr\u00eancia|Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  await expect(sendChatMessage(page, "Internet agora vence dia 15")).resolves.toMatch(
    /Internet.*dia 15/i,
  );
  await page.goto("/agenda");
  const internet = page
    .locator("li")
    .filter({ hasText: /Internet/i })
    .last();
  await expect(internet).toContainText(/Dia 15/i);
  await expect(internet).toContainText(/R\$\s?120,00/);
});

test("Fase 15C: pausa exclui do total e retomada restaura", async ({ page }) => {
  await expect(
    sendChatMessage(page, "Netflix especial 45 todo m\u00eas no dia 5"),
  ).resolves.toMatch(/Criei.*recorr\u00eancia|j\u00e1 estava/i);
  await expect(sendChatMessage(page, "Academia especial 90 por m\u00eas dia 15")).resolves.toMatch(
    /Criei uma recorr\u00eancia|Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  await expect(sendChatMessage(page, "Pause minha Academia especial")).resolves.toMatch(
    /Pausei.*Academia especial/i,
  );
  const pausedTotal = await sendChatMessage(
    page,
    "Quanto gasto por m\u00eas com recorr\u00eancias?",
  );
  const pausedAmount = Number(
    pausedTotal
      .replace(/[^0-9,]/g, "")
      .replace(".", "")
      .replace(",", "."),
  );
  await expect(sendChatMessage(page, "Reative minha Academia especial")).resolves.toMatch(
    /Reativei.*Academia especial/i,
  );
  const resumedTotal = await sendChatMessage(
    page,
    "Quanto gasto por m\u00eas com recorr\u00eancias?",
  );
  const resumedAmount = Number(
    resumedTotal
      .replace(/[^0-9,]/g, "")
      .replace(".", "")
      .replace(",", "."),
  );
  expect(resumedAmount - pausedAmount).toBe(90);
});
test("Fase 15D: totais mensal, anual e recorrencia mais cara", async ({ page }) => {
  const toAmount = (value: string) =>
    Number(
      value
        .replace(/[^0-9,]/g, "")
        .replace(".", "")
        .replace(",", "."),
    );
  const before = toAmount(
    await sendChatMessage(page, "Quanto gasto por m\u00eas com recorr\u00eancias?"),
  );
  await expect(sendChatMessage(page, "CofrePlus 900 todo m\u00eas no dia 20")).resolves.toMatch(
    /Criei uma recorr\u00eancia|Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  const monthly = await sendChatMessage(page, "Quanto gasto por m\u00eas com recorr\u00eancias?");
  expect(toAmount(monthly) - before).toBe(900);
  await expect(
    sendChatMessage(page, "Quanto gasto por ano com recorr\u00eancias?"),
  ).resolves.toMatch(
    new RegExp(String(Math.round(toAmount(monthly) * 12)).replace(/(\d)(?=(\d{3})+$)/g, "$1\\.")),
  );
  await expect(sendChatMessage(page, "Qual minha recorr\u00eancia mais cara?")).resolves.toMatch(
    /CofrePlus.*R\$\s?900,00/i,
  );
});
test("Fase 15E: recorrencia ambigua nao altera arbitrariamente", async ({ page }) => {
  await expect(sendChatMessage(page, "Netflix pessoal 39 todo m\u00eas no dia 5")).resolves.toMatch(
    /Criei uma recorr\u00eancia|Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  await expect(sendChatMessage(page, "Netflix familia 55 todo m\u00eas no dia 5")).resolves.toMatch(
    /Criei uma recorr\u00eancia|Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  await expect(sendChatMessage(page, "Mude Netflix para 60 reais")).resolves.toMatch(
    /mais de uma recorr\u00eancia|Netflix pessoal|Netflix familia/i,
  );
});

test("Fase 16A: solicita confirma\u00e7\u00e3o antes de excluir transa\u00e7\u00e3o", async ({
  page,
}) => {
  await completeExpense(page, "Gastei 37 reais ontem no mercado", 37);
  const request = await sendChatMessage(page, "Apague o gasto de 37 reais do mercado de ontem");
  expect(request).toMatch(/confirma|permanente|Encontrei este lan\u00e7amento/i);
  await openHistory(page);
  await expect(page.locator("li").filter({ hasText: /R\$\s?37,00/i })).toHaveCount(1);
  const confirmed = await sendChatMessage(
    page,
    "Confirmo excluir o gasto de Mercado de R$37,00 de ontem",
  );
  expect(confirmed).toMatch(/Exclu\u00ed.*Mercado|exclus\u00e3o/i);
  await openHistory(page);
  await page.reload();
  await expect(page.locator("li").filter({ hasText: /R\$\s?37,00/i })).toHaveCount(0);
});

test("Fase 16B: ambiguidade impede exclus\u00e3o de transa\u00e7\u00e3o", async ({ page }) => {
  const protectedBaselineBefore = await readProtectedBaseline();
  const t1 = await completeExpense(page, "Gastei 31 reais ontem no mercado", 31);
  const t2 = await completeExpense(page, "Gastei 32 reais ontem no mercado", 32);
  console.info(`PHASE26F_DELETE_T1_ID=${t1}`);
  console.info(`PHASE26F_DELETE_T2_ID=${t2}`);
  const beforeDelete = await snapshotE2ERowIds(["transactions"]);
  const response = await sendChatMessage(page, "Apague o mercado de ontem");
  expect(response).toMatch(/mais de um lan\u00e7amento|Informe o valor/i);
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeDelete);
  const target = await sendChatMessage(page, "O de 31");
  expect(target).toMatch(/confirma|permanente|Encontrei este lan\u00e7amento/i);
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeDelete);
  await expect(sendChatMessage(page, "não")).resolves.toMatch(/n\u00e3o exclu\u00ed nada/i);
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeDelete);
  const staleConfirmation = await sendChatMessage(page, "sim");
  expect(staleConfirmation).toMatch(
    /confirma\u00e7\u00e3o vaga|refer\u00eancia completa|IA est\u00e1 desativada/i,
  );
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeDelete);

  await expect(sendChatMessage(page, "Apague o mercado de ontem")).resolves.toMatch(
    /mais de um lan\u00e7amento|Informe o valor/i,
  );
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeDelete);
  await expect(sendChatMessage(page, "O de 31")).resolves.toMatch(
    /confirma|permanente|Encontrei este lan\u00e7amento/i,
  );
  expect(await snapshotE2ERowIds(["transactions"])).toEqual(beforeDelete);
  const confirmed = await sendChatMessage(page, "sim");
  expect(confirmed).toMatch(/Exclu[ií].*(?:gasto|receita)/i);
  const remaining = await readE2ERows<{ id: string }>("transactions", "id");
  expect(remaining.some((row) => row.id === t1)).toBe(false);
  expect(remaining.some((row) => row.id === t2)).toBe(true);
  if (protectedBaselineBefore)
    expect(await readProtectedBaseline()).toEqual(protectedBaselineBefore);
});

test("Fase 16C: cancelamento n\u00e3o ressuscita exclus\u00e3o", async ({ page }) => {
  await completeExpense(page, "Gastei 34 reais ontem no mercado", 34);
  await sendChatMessage(page, "Apague o gasto de 34 reais do mercado de ontem");
  await expect(sendChatMessage(page, "Esquece isso")).resolves.toMatch(
    /n\u00e3o exclu\u00ed nada/i,
  );
  const response = await sendChatMessage(page, "sim");
  expect(response).toMatch(
    /confirma\u00e7\u00e3o vaga|refer\u00eancia completa|IA est\u00e1 desativada/i,
  );
  await openHistory(page);
  await expect(page.locator("li").filter({ hasText: /R\$\s?34,00/i })).toHaveCount(1);
});

test("Fase 16D: cancela recorr\u00eancia com confirma\u00e7\u00e3o e preserva hist\u00f3rico", async ({
  page,
}) => {
  await expect(sendChatMessage(page, "Streaming Azul 25 todo m\u00eas no dia 28")).resolves.toMatch(
    /Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  const request = await sendChatMessage(page, "Cancelar Streaming Azul");
  expect(request).toMatch(/quer cancelar|confirma|Hist\u00f3rico/i);
  expect(request).toMatch(/Streaming Azul|R\$\s?25,00/i);
  await expect(sendChatMessage(page, "Confirmo cancelar Streaming Azul")).resolves.toMatch(
    /Cancelei.*Streaming Azul/i,
  );
  await openAgenda(page);
  await page.reload();
  await expect(page.locator("li").filter({ hasText: /Streaming Azul/i })).toHaveCount(0);
});

test("Fase 16E: pausa continua diferente de cancelamento", async ({ page }) => {
  await expect(sendChatMessage(page, "Pilates Azul 70 todo m\u00eas no dia 12")).resolves.toMatch(
    /Criei.*recorr\u00eancia|j\u00e1 estava/i,
  );
  await expect(sendChatMessage(page, "Pause Pilates Azul")).resolves.toMatch(
    /Pausei.*Pilates Azul/i,
  );
  await openAgenda(page);
  const paused = page
    .locator("section")
    .filter({ hasText: "Gastos recorrentes" })
    .locator("li")
    .filter({ hasText: /Pilates Azul/i });
  await expect(paused).toHaveCount(1);
  await expect(paused).toContainText(/Pausada/i);
  await expect(sendChatMessage(page, "Reative Pilates Azul")).resolves.toMatch(
    /Reativei.*Pilates Azul/i,
  );
  await openAgenda(page);
  await expect(
    page
      .locator("section")
      .filter({ hasText: "Gastos recorrentes" })
      .locator("li")
      .filter({ hasText: /Pilates Azul/i }),
  ).not.toContainText(/Pausada/i);
});

test("Fase 17C2-A: cria orçamento e consulta consumo", async ({ page }) => {
  await expect(sendChatMessage(page, "Defina 600 reais para saúde este mês")).resolves.toMatch(
    /R\$\s?600,00|orçamento/i,
  );
  await completeExpense(page, "Gastei 100 reais no remédio hoje", 100);
  await completeExpense(page, "Gastei 200 reais no remédio hoje", 200);
  await expect(sendChatMessage(page, "Quanto ainda posso gastar com saúde?")).resolves.toMatch(
    /R\$\s?300,00/i,
  );
  await expect(sendChatMessage(page, "Quanto já usei do orçamento de saúde?")).resolves.toMatch(
    /R\$\s?300,00|50/i,
  );
  await page.goto("/orcamentos");
  await expect(page.getByRole("heading", { name: "Orçamentos" })).toBeVisible();
  await expect(page.getByTestId("budget-card").filter({ hasText: "Saúde" })).toContainText(
    /R\$\s?300,00.*R\$\s?600,00|R\$\s?600,00.*R\$\s?300,00/i,
  );
});

test("Fase 17C2-B: atualiza orçamento sem duplicar e aceita alias", async ({ page }) => {
  await expect(sendChatMessage(page, "Defina 600 reais para saúde este mês")).resolves.toMatch(
    /R\$\s?600,00|orçamento/i,
  );
  await completeExpense(page, "Gastei 100 reais no remédio hoje", 100);
  await completeExpense(page, "Gastei 200 reais no remédio hoje", 200);
  await expect(
    sendChatMessage(page, "Passe meu orçamento de saúde para 700 reais"),
  ).resolves.toMatch(/R\$\s?700,00/i);
  await expect(sendChatMessage(page, "Quanto ainda posso gastar com saúde?")).resolves.toMatch(
    /R\$\s?400,00/i,
  );
  await expect(sendChatMessage(page, "Defina 500 reais para comida este mês")).resolves.toMatch(
    /Alimenta/i,
  );
  await page.goto("/orcamentos");
  await expect(page.getByTestId("budget-card").filter({ hasText: "Saúde" })).toHaveCount(1);
});

test("Fase 17C2-C: identifica mais comprometido, excedido e atenção", async ({ page }) => {
  await expect(sendChatMessage(page, "Defina 400 reais para transporte este mês")).resolves.toMatch(
    /R\$\s?400,00/i,
  );
  await completeExpense(page, "Gastei 350 reais de transporte hoje", 350);
  await expect(sendChatMessage(page, "Qual orçamento está mais comprometido?")).resolves.toMatch(
    /Transporte.*87|87.*Transporte/i,
  );
  await expect(sendChatMessage(page, "Defina 1000 reais para moradia este mês")).resolves.toMatch(
    /R\$\s?1\.000,00/i,
  );
  await completeExpense(page, "Gastei 850 reais na internet hoje", 850);
  await completeExpense(page, "Gastei 200 reais de transporte hoje", 200);
  await expect(sendChatMessage(page, "Estourou algum orçamento?")).resolves.toMatch(/Transporte/i);
  const attention = await sendChatMessage(page, "Estou perto de estourar algum orçamento?");
  expect(attention).toMatch(/Moradia/i);
  expect(attention).not.toMatch(/Transporte/i);
});

test("Fase 17C2-D: bloqueia salário e categorias desconhecidas", async ({ page }) => {
  const salary = await sendChatMessage(page, "Defina 500 reais de orçamento para salário");
  expect(salary).toMatch(/Salário.*categoria de receita|não pode/i);
  const unknown = await sendChatMessage(
    page,
    "Defina 700 reais de orçamento para viagens interplanetárias",
  );
  expect(unknown).toMatch(/Não reconheci essa categoria/i);
  await page.goto("/orcamentos");
  await expect(page.getByTestId("budget-card").filter({ hasText: "Salário" })).toHaveCount(0);
});

test("Fase 17C2-E: preserva precedência entre consulta financeira e orçamento", async ({
  page,
}) => {
  await expect(sendChatMessage(page, "Defina 600 reais para saúde este mês")).resolves.toMatch(
    /R\$\s?600,00|orçamento/i,
  );
  await completeExpense(page, "Gastei 100 reais no remédio hoje", 100);
  await completeExpense(page, "Gastei 200 reais no remédio hoje", 200);
  const normalQuery = await sendChatMessage(page, "Quanto gastei com saúde este mês?");
  expect(normalQuery).toMatch(/R\$\s?300,00/i);
  expect(normalQuery).not.toMatch(/orçamento.*já gastou|pode gastar/i);
  const budgetQuery = await sendChatMessage(page, "Quanto já usei do orçamento de saúde?");
  expect(budgetQuery).toMatch(/R\$\s?300,00|50/i);
});

test("Fase 20D: Chat responde projeção determinística e sem IA", async ({ page }) => {
  const day = new Date();
  day.setDate(day.getDate() + 2);
  const dueDay = day.getDate();
  await expect(
    sendChatMessage(page, `Projeção internet 120 todo mes no dia ${dueDay}`),
  ).resolves.toMatch(/R\$\s?120,00|recorrencia/i);
  const answer = await sendChatMessage(page, "Quanto tenho para pagar nos proximos 7 dias?");
  expect(answer).toMatch(/R\$\s?120,00/);
  expect(answer).toMatch(/compromissos cadastrados/i);
  expect(answer).not.toMatch(/an[aá]lise por IA est[aá] desativada/i);
});

test("Fase 20D: Dashboard exibe visão conhecida após sync e Analytics", async ({ page }) => {
  const day = new Date();
  day.setDate(day.getDate() + 3);
  const dueDay = day.getDate();
  await expect(
    sendChatMessage(page, `Projeção academia 90 todo mes no dia ${dueDay}`),
  ).resolves.toMatch(/R\$\s?90,00|recorrencia/i);
  await page.goto("/dashboard");
  await expect(page.getByRole("region", { name: "Visão à frente" })).toBeVisible();
  await expect(page.getByText("Próximos 7 dias")).toBeVisible();
  await expect(page.getByText("Considera apenas compromissos cadastrados.")).toBeVisible();
});

test("Fase 20D: Chat responde resultado após compromissos conhecidos", async ({ page }) => {
  await expect(sendChatMessage(page, "Recebi 1000 reais de salario")).resolves.toMatch(
    /R\$\s?1\.000,00|Sal[aá]rio/i,
  );
  const day = new Date();
  day.setDate(day.getDate() + 4);
  const dueDay = day.getDate();
  await expect(
    sendChatMessage(page, `Projeção luz 200 todo mes no dia ${dueDay}`),
  ).resolves.toMatch(/R\$\s?200,00|recorrencia/i);
  const answer = await sendChatMessage(page, "Como fica meu mes depois das contas?");
  expect(answer).toMatch(/resultado atual|compromissos conhecidos|resultado fica/i);
  expect(answer).toMatch(/n[aãá]o inclui gastos espont[aâ]neos futuros/i);
});

test.describe("Fase 18B: Analytics deterministico", () => {
  test.beforeAll(async () => {
    await seedAnalyticsScenario();
  });

  test("monthly close usa dados reais de julho sem marcar parcial", async ({ page }) => {
    const answer = await sendChatMessage(page, "Como foi julho de 2026?");
    expect(answer).toMatch(/R\$\s?5\.000,00/);
    expect(answer).toMatch(/R\$\s?1\.000,00/);
    expect(answer).toMatch(/R\$\s?4\.000,00/);
    expect(answer).toMatch(/80%/);
    expect(answer).toMatch(/julho de 2026/i);
    expect(answer).not.toMatch(/parcial|até agora/i);
  });

  test("comparacao de julho com junho informa variacoes reais", async ({ page }) => {
    const answer = await sendChatMessage(page, "Compare julho de 2026 com o mês anterior");
    expect(answer).toMatch(/R\$\s?4\.500,00/);
    expect(answer).toMatch(/R\$\s?5\.000,00/);
    expect(answer).toMatch(/R\$\s?800,00/);
    expect(answer).toMatch(/R\$\s?1\.000,00/);
    expect(answer).toMatch(/R\$\s?500,00/);
    expect(answer).toMatch(/R\$\s?200,00/);
    expect(answer).toMatch(/25%/);
  });

  test("top categorias respeita ordem e limite", async ({ page }) => {
    const answer = await sendChatMessage(
      page,
      "Quais foram minhas 3 maiores categorias de gasto em julho de 2026?",
    );
    expect(answer).toMatch(/1\. Alimentação.*R\$\s?600,00/is);
    expect(answer).toMatch(/2\. Transporte.*R\$\s?300,00/is);
    expect(answer).toMatch(/3\. Lazer.*R\$\s?100,00/is);
  });

  test("query financeira antiga mantém precedência sobre Analytics", async ({ page }) => {
    const answer = await sendChatMessage(page, "Quanto gastei com alimentação em julho de 2026?");
    expect(answer).toMatch(/R\$\s?600,00/);
    expect(answer).not.toMatch(/Resumo de|taxa de economia/i);
  });

  test("fechamento de mês sem dados responde deterministicamente", async ({ page }) => {
    const answer = await sendChatMessage(page, "Como foi maio de 2026?");
    expect(answer).toMatch(/não encontrei movimentações registradas/i);
    expect(answer).not.toMatch(/análise por IA está desativada/i);
  });
});
