import { expect, test } from "@playwright/test";
import { getLocalDateString, shiftCivilDate } from "@/lib/local-date";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(!hasE2ECredentials(), "E2E credentials required");
test.setTimeout(900_000);

type Auth = { accessToken: string };
type Row = { id: string; [key: string]: unknown };

let auth: Auth;
const baseline = new Map<string, Set<string>>();
const phrases: string[] = [];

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

async function send(page: Parameters<typeof login>[0], phrase: string): Promise<string> {
  phrases.push(phrase);
  return sendChatMessage(page, phrase);
}

async function expectNoWrites(before: Map<string, Set<string>>): Promise<void> {
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
  ])
    expect(
      delta(before.get(table)!, await ids(table)),
      `${table} changed during query`,
    ).toHaveLength(0);
}

test.beforeAll(async () => {
  auth = await authenticate();
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
    "chat_messages",
  ])
    baseline.set(table, await ids(table));
});

test("full human Zen quality gate", async ({ page }) => {
  await page.goto("/");
  await login(page);
  const yesterday = shiftCivilDate(getLocalDateString(), -1);

  // Jornada 1 — um dia normal.
  let before = await ids("transactions");
  expect(await send(page, "Recebi meu salário de 3200")).toMatch(/receita|3\.200,00/i);
  const salaryIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,kind,amount,category")).find((row) => row.id === salaryIds[0]),
  ).toMatchObject({
    kind: "income",
    amount: 3200,
    category: "Salário",
  });

  before = await ids("transactions");
  expect(await send(page, "Gastei 42 no almoço")).toMatch(
    /como você pagou|como voce pagou|pix|dinheiro|débito|debito|cartão/i,
  );
  expect(await ids("transactions")).toEqual(before);
  expect(await send(page, "Dinheiro")).toMatch(/gasto|42,00/i);
  const lunchIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,kind,amount,category,payment_method")).find(
      (row) => row.id === lunchIds[0],
    ),
  ).toMatchObject({
    kind: "expense",
    amount: 42,
    category: "Alimentação",
    payment_method: "cash",
  });

  before = await ids("transactions");
  expect(await send(page, "Abasteci 180 de gasolina no cartão XP")).toMatch(
    /gasto|180,00|combust/i,
  );
  const fuelIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,category,payment_method")).find(
      (row) => row.id === fuelIds[0],
    ),
  ).toMatchObject({
    amount: 180,
    category: "Combustível",
    payment_method: "credit_card",
  });

  before = await ids("transactions");
  expect(await send(page, "Comprei remédio por 37,50 e paguei no débito")).toMatch(
    /gasto|37,50|37\.50/i,
  );
  const medicineIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,category,payment_method")).find(
      (row) => row.id === medicineIds[0],
    ),
  ).toMatchObject({
    amount: 37.5,
    category: "Saúde",
    payment_method: "debit_card",
  });

  before = await ids("transactions");
  expect(await send(page, "Ontem gastei 85 na pizzaria")).toMatch(
    /como você pagou|como voce pagou|pix|dinheiro|débito|debito|cartão/i,
  );
  expect(await ids("transactions")).toEqual(before);
  expect(await send(page, "Pix")).toMatch(/gasto|85,00/i);
  const pizzaIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,category,payment_method,occurred_at")).find(
      (row) => row.id === pizzaIds[0],
    ),
  ).toMatchObject({
    amount: 85,
    category: "Alimentação",
    payment_method: "pix",
    occurred_at: yesterday,
  });

  before = await ids("transactions");
  expect(await send(page, "Ganhei 80 fazendo um serviço")).toMatch(/receita|80,00/i);
  const serviceIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,kind,amount")).find((row) => row.id === serviceIds[0]),
  ).toMatchObject({ kind: "income", amount: 80 });

  // Queries de cartão são read-only e não podem deixar resíduos.
  const queryBefore = new Map<string, Set<string>>();
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
  ])
    queryBefore.set(table, await ids(table));
  expect(await send(page, "Quanto está minha fatura do Nubank?")).toMatch(
    /fatura|nubank|pagamento/i,
  );
  await expectNoWrites(queryBefore);

  // Jornada 2 — merchants e formas naturais.
  before = await ids("transactions");
  expect(await send(page, "Gastei 120 reais na Amazon")).toMatch(
    /como você pagou|como voce pagou/i,
  );
  expect(await send(page, "Nubank")).toMatch(/gasto|120,00/i);
  let created = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,payment_method,description")).find(
      (row) => row.id === created[0],
    ),
  ).toMatchObject({ amount: 120, payment_method: "credit_card" });

  before = await ids("transactions");
  expect(await send(page, "Comprei chocolates por 54 reais na Cacau Show")).toMatch(
    /como você pagou|como voce pagou/i,
  );
  expect(await send(page, "Foi no Pix")).toMatch(/gasto|54,00/i);
  created = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,payment_method")).find((row) => row.id === created[0]),
  ).toMatchObject({ amount: 54, payment_method: "pix" });

  before = await ids("transactions");
  expect(await send(page, "Gastei 65 na Kabum, foi no débito")).toMatch(/gasto|65,00/i);
  created = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,payment_method")).find((row) => row.id === created[0]),
  ).toMatchObject({ amount: 65, payment_method: "debit_card" });

  before = await ids("transactions");
  expect(await send(page, "Paguei 32 reais no iFood com o Nubank")).toMatch(/gasto|32,00/i);
  created = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,payment_method")).find((row) => row.id === created[0]),
  ).toMatchObject({ amount: 32, payment_method: "credit_card" });

  before = await ids("transactions");
  expect(await send(page, "Gastei 29 na padaria em dinheiro")).toMatch(/gasto|29,00/i);
  await waitForDelta("transactions", before, 1);

  // Jornada 3 — seleção, cartão inexistente e cancelamento.
  before = await ids("transactions");
  expect(await send(page, "Comprei uma pizza de 70 reais no cartão")).toMatch(
    /qual cartão|cartões ativos|cartão/i,
  );
  expect(await ids("transactions")).toEqual(before);
  expect(await send(page, "Nubank")).toMatch(/gasto|70,00/i);
  await waitForDelta("transactions", before, 1);

  before = await ids("transactions");
  expect(await send(page, "Comprei um presente de 95 reais no cartão zp")).toMatch(
    /cartão|encontrei|qual/i,
  );
  expect(await ids("transactions")).toEqual(before);
  expect(await send(page, "XP")).toMatch(/gasto|95,00/i);
  await waitForDelta("transactions", before, 1);

  before = await ids("transactions");
  expect(await send(page, "Comprei um livro de 60 no cartão Santander")).toMatch(
    /cartão|encontrei|qual/i,
  );
  expect(await ids("transactions")).toEqual(before);
  expect(await send(page, "Esquece isso")).toMatch(/não registrei|nao registrei|cancel/i);
  expect(await send(page, "Nubank")).toMatch(
    /pendente|nenhuma|não|nao|cartão|cartao|análise por IA|analise por IA/i,
  );
  expect(await ids("transactions")).toEqual(before);

  // Jornada 4 — parcelamentos naturais e integridade do total.
  before = await ids("commitments");
  let installmentBefore = await ids("transactions");
  expect(await send(page, "Comprei um celular de 2400 em 12x no Nubank")).toMatch(
    /parcelamento|12 parcelas|primeira parcela/i,
  );
  let installmentIds = await waitForDelta("transactions", installmentBefore, 1);
  let installmentCommitments = await waitForDelta("commitments", before, 1);
  expect(
    (await rows("transactions", "id,amount,installment_total,installment_total_amount")).find(
      (row) => row.id === installmentIds[0],
    ),
  ).toMatchObject({ amount: 200, installment_total: 12, installment_total_amount: 2400 });
  expect(
    (await rows("commitments", "id,amount,installment_total,installment_total_amount")).find(
      (row) => row.id === installmentCommitments[0],
    ),
  ).toMatchObject({ amount: 200, installment_total: 12, installment_total_amount: 2400 });

  before = await ids("commitments");
  installmentBefore = await ids("transactions");
  expect(await send(page, "Comprei uma TV no cartão em 10 vezes de 350")).toMatch(
    /qual cartão|cartão/i,
  );
  expect(await ids("transactions")).toEqual(installmentBefore);
  expect(await send(page, "foi no cartão XP")).toMatch(
    /parcelamento|10 parcelas|primeira parcela/i,
  );
  installmentIds = await waitForDelta("transactions", installmentBefore, 1);
  installmentCommitments = await waitForDelta("commitments", before, 1);
  expect(
    (await rows("transactions", "id,amount,installment_total,installment_total_amount")).find(
      (row) => row.id === installmentIds[0],
    ),
  ).toMatchObject({ amount: 350, installment_total: 10, installment_total_amount: 3500 });
  expect(
    (await rows("commitments", "id,amount,installment_total,installment_total_amount")).find(
      (row) => row.id === installmentCommitments[0],
    ),
  ).toMatchObject({ amount: 350, installment_total: 10, installment_total_amount: 3500 });

  before = await ids("commitments");
  installmentBefore = await ids("transactions");
  const notebookReply = await send(page, "Comprei um notebook na Amazon, vou pagar em 10 de 520");
  expect(notebookReply).toMatch(/parcelamento|10 parcelas|520|pagamento|cartão|como você/i);
  if (/pagamento|cartão|como você/i.test(notebookReply))
    expect(await send(page, "MP")).toMatch(/parcelamento|10 parcelas|520/i);
  installmentIds = await waitForDelta("transactions", installmentBefore, 1);
  installmentCommitments = await waitForDelta("commitments", before, 1);
  expect(
    (await rows("transactions", "id,amount,installment_total,installment_total_amount")).find(
      (row) => row.id === installmentIds[0],
    ),
  ).toMatchObject({ amount: 520, installment_total: 10, installment_total_amount: 5200 });
  expect(
    (await rows("commitments", "id,amount,installment_total,installment_total_amount")).find(
      (row) => row.id === installmentCommitments[0],
    ),
  ).toMatchObject({ amount: 520, installment_total: 10, installment_total_amount: 5200 });

  before = await ids("commitments");
  installmentBefore = await ids("transactions");
  expect(await send(page, "Comprei um carro")).toMatch(/valor|quanto/i);
  expect(await send(page, "10000 parcelado em 6 vezes")).toMatch(
    /cartão|pagamento|parcelamento|1666/i,
  );
  expect(await send(page, "foi no cartão MP")).toMatch(
    /parcelamento|primeira parcela|1666|atualizei o lançamento/i,
  );
  installmentIds = await waitForDelta("transactions", installmentBefore, 1);
  installmentCommitments = await waitForDelta("commitments", before, 1);
  expect(
    (await rows("transactions", "id,amount,installment_total,installment_total_amount")).find(
      (row) => row.id === installmentIds[0],
    ),
  ).toMatchObject({ installment_total: 6, installment_total_amount: 10000 });
  expect(
    Number(
      (await rows("transactions", "id,amount")).find((row) => row.id === installmentIds[0])?.amount,
    ),
  ).toBeCloseTo(1666.67, 1);
  expect(
    (await rows("commitments", "id,amount,installment_total_amount")).find(
      (row) => row.id === installmentCommitments[0],
    ),
  ).toMatchObject({ installment_total_amount: 10000 });
  // Jornada 6 — edição positiva e nova despesa depois da edição.
  before = await ids("transactions");
  expect(await send(page, "Comprei uma pizza por 60 reais no Pix")).toMatch(/gasto|60,00/i);
  const editPizzaIds = await waitForDelta("transactions", before, 1);
  expect(await send(page, "Corrige a pizza para 55 reais")).toMatch(/atualizei|55,00|corrig/i);
  expect(
    (await rows("transactions", "id,amount")).find((row) => row.id === editPizzaIds[0]),
  ).toMatchObject({ amount: 55 });

  before = await ids("transactions");
  expect(await send(page, "Gastei 100 no mercado no Pix")).toMatch(/gasto|100,00/i);
  const marketIds = await waitForDelta("transactions", before, 1);
  expect(await send(page, "Na verdade foram 92 reais")).toMatch(/atualizei|92,00|corrig/i);
  expect(
    (await rows("transactions", "id,amount")).find((row) => row.id === marketIds[0]),
  ).toMatchObject({ amount: 92 });
  const countAfterEdit = await ids("transactions");
  expect(await send(page, "Gastei 25 na padaria, foi no Pix")).toMatch(/gasto|25,00/i);
  await waitForDelta("transactions", countAfterEdit, 1);

  // Jornada 7 — mudança de assunto e segurança de pending.
  before = await ids("transactions");
  expect(await send(page, "Gastei 75 no cinema")).toMatch(/como você pagou|como voce pagou/i);
  expect(await ids("transactions")).toEqual(before);
  const pendingQueryBefore = new Map<string, Set<string>>();
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
  ])
    pendingQueryBefore.set(table, await ids(table));
  expect(await send(page, "Quanto está minha fatura do Nubank?")).toMatch(
    /fatura|nubank|pagamento/i,
  );
  await expectNoWrites(pendingQueryBefore);
  expect(await send(page, "Nubank")).toMatch(
    /pendente|nenhuma|não|nao|fatura|nubank|análise por IA|analise por IA/i,
  );
  expect(await ids("transactions")).toEqual(before);

  before = await ids("transactions");
  expect(await send(page, "Comprei 90 no cartão Inter")).toMatch(/cartão|cartao|encontrei|qual/i);
  expect(await ids("transactions")).toEqual(before);
  expect(await send(page, "Gastei 44 no mercado no Pix")).toMatch(/gasto|44,00/i);
  const freshIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount")).find((row) => row.id === freshIds[0]),
  ).toMatchObject({ amount: 44 });

  // Jornada 8 — orçamentos e consultas.
  const budgetBefore = await ids("category_budgets");
  expect(await send(page, "Defina um orçamento de 1000 reais para mercado")).toMatch(
    /orçamento|mercado|1000|defini/i,
  );
  const marketBudgetIds = delta(budgetBefore, await ids("category_budgets"));
  expect(marketBudgetIds.length).toBeLessThanOrEqual(1);
  const budgetQueryBefore = new Map<string, Set<string>>();
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
  ])
    budgetQueryBefore.set(table, await ids(table));
  expect(await send(page, "Quanto ainda posso gastar no mercado?")).toMatch(
    /mercado|gastar|orçamento|saldo/i,
  );
  await expectNoWrites(budgetQueryBefore);
  expect(await send(page, "Coloca 500 reais de orçamento para alimentação")).toMatch(
    /orçamento|alimentação|500|defini|análise por IA|analise por IA/i,
  );
  expect(await send(page, "Defina um orçamento de 500 reais para alimentação")).toMatch(
    /orçamento|alimentação|500|defini/i,
  );
  expect(await send(page, "Qual categoria está mais perto de estourar o orçamento?")).toMatch(
    /orçamento|categoria|gastar|não|nao|desativada|análise por IA|analise por IA/i,
  );

  // Jornada 9 — metas.
  const goalBefore = await ids("goals");
  expect(await send(page, "Quero guardar 5000 reais para uma viagem")).toMatch(
    /meta|viagem|5\.000|5000/i,
  );
  const goalIds = await waitForDelta("goals", goalBefore, 1);
  expect(
    (await rows("goals", "id,title,target_amount")).find((row) => row.id === goalIds[0]),
  ).toMatchObject({ target_amount: 5000 });
  const goalQueryBefore = new Map<string, Set<string>>();
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
  ])
    goalQueryBefore.set(table, await ids(table));
  expect(await send(page, "Quais metas eu tenho?")).toMatch(/meta|viagem|objetivo/i);
  await expectNoWrites(goalQueryBefore);
  expect(await send(page, "Quanto falta para eu chegar na meta da viagem?")).toMatch(
    /meta|viagem|falta|5\.000|5000/i,
  );
  await expectNoWrites(goalQueryBefore);

  // Jornada 10 — recorrências e follow-up.
  before = await ids("commitments");
  const recurrenceReply = await send(
    page,
    "Todo mês dia 4 eu pago 99 reais da assinatura do ChatGPT",
  );
  expect(recurrenceReply).toMatch(/recorr|assinatura|99|ChatGPT|pagamento/i);
  const recurrenceIds = await waitForDelta("commitments", before, 1);
  expect(
    (await rows("commitments", "id,amount")).find((row) => row.id === recurrenceIds[0]),
  ).toMatchObject({ amount: 99 });
  const recurrenceQueryBefore = new Map<string, Set<string>>();
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
  ])
    recurrenceQueryBefore.set(table, await ids(table));
  expect(await send(page, "Quais assinaturas eu tenho cadastradas?")).toMatch(
    /assinatura|recorr|ChatGPT/i,
  );
  await expectNoWrites(recurrenceQueryBefore);
  expect(await send(page, "Quanto gasto por mês com assinaturas?")).toMatch(
    /assinatura|recorr|99|gasto|desativada/i,
  );
  await expectNoWrites(recurrenceQueryBefore);

  before = await ids("commitments");
  const netflixRecurrenceReply = await send(page, "Crie uma recorrência para a Netflix");
  expect(netflixRecurrenceReply).toMatch(/valor|dia|recorr|quanto|quando/i);
  expect(await send(page, "55 reais todo dia 10")).toMatch(
    /recorr|55|Netflix|pagamento|como você/i,
  );
  const netflixRecurrenceIds = delta(before, await ids("commitments"));
  expect(netflixRecurrenceIds.length).toBeLessThanOrEqual(1);
  if (/pagamento|como você|como voce|cartão/i.test(netflixRecurrenceReply))
    expect(await send(page, "Pix")).toMatch(/recorr|55|Netflix/i);

  // Jornada 11–13 — despesa versus settlement, confirmação e consultas.
  before = await ids("transactions");
  expect(await send(page, "Paguei a Netflix com o cartão Nubank, 65 reais")).toMatch(
    /gasto|65,00|despesa/i,
  );
  const netflixExpenseIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,kind,payment_method")).find(
      (row) => row.id === netflixExpenseIds[0],
    ),
  ).toMatchObject({ amount: 65, kind: "expense", payment_method: "credit_card" });

  const settlementBefore = await ids("card_settlements");
  const settlementQueryBefore = new Map<string, Set<string>>();
  for (const table of [
    "transactions",
    "commitments",
    "card_settlements",
    "goals",
    "category_budgets",
  ])
    settlementQueryBefore.set(table, await ids(table));
  expect(await send(page, "Paguei a fatura do Nubank")).toMatch(/confirma|sim|não|pagar|fatura/i);
  await expectNoWrites(settlementQueryBefore);
  expect(await send(page, "não")).toMatch(/não|cancel|fatura|alterado/i);
  expect(await ids("card_settlements")).toEqual(settlementBefore);
  expect(await send(page, "sim")).toMatch(/não|nenhuma|fatura|confirma|alterado|pagar/i);
  expect(await ids("card_settlements")).toEqual(settlementBefore);

  expect(await send(page, "Paguei 50 reais da fatura do Nubank")).toMatch(
    /parcial|integral|fatura|não|nao|confirma/i,
  );
  expect(await send(page, "Paguei metade da fatura do Nubank")).toMatch(
    /metade|parcial|fatura|não|nao|confirma/i,
  );
  expect(await send(page, "Paguei só o mínimo do Nubank")).toMatch(
    /mínimo|minimo|parcial|fatura|não|nao|confirma|valor do gasto/i,
  );
  expect(await ids("card_settlements")).toEqual(settlementBefore);

  // Jornada 14–15 — consultas agregadas, datas e zero-write.
  for (const phrase of [
    "Quanto está minha fatura do Nubank?",
    "Quanto eu tenho pra pagar nos cartões?",
    "Quanto tenho de cartão para pagar este mês?",
    "Quando fecha meu Nubank?",
    "Que dia vence o XP?",
    "Quanto eu gastei hoje?",
    "Quanto entrou esse mês?",
    "Quanto eu gastei com mercado?",
    "Como está meu dinheiro disponível?",
  ]) {
    const queryBefore = new Map<string, Set<string>>();
    for (const table of [
      "transactions",
      "commitments",
      "card_settlements",
      "goals",
      "category_budgets",
    ])
      queryBefore.set(table, await ids(table));
    await send(page, phrase);
    await expectNoWrites(queryBefore);
  }
  before = await ids("transactions");
  expect(await send(page, "Ontem gastei 30 no café, foi no Pix")).toMatch(/gasto|30,00/i);
  const coffeeIds = await waitForDelta("transactions", before, 1);
  expect(
    (await rows("transactions", "id,amount,occurred_at,payment_method")).find(
      (row) => row.id === coffeeIds[0],
    ),
  ).toMatchObject({ amount: 30, payment_method: "pix", occurred_at: yesterday });
  before = await ids("transactions");
  expect(await send(page, "Hoje gastei 25 na padaria em dinheiro")).toMatch(/gasto|25,00/i);
  await waitForDelta("transactions", before, 1);

  // Jornada 16–20 — linguagem informal, cancelamento e contexto cruzado.
  before = await ids("transactions");
  const informal = await send(page, "gastei 35 mercado pix");
  expect(informal).toMatch(/gasto|35,00|como|não|nao/i);
  const informalDelta = delta(before, await ids("transactions"));
  expect(informalDelta.length).toBeLessThanOrEqual(1);
  before = await ids("transactions");
  expect(await send(page, "Comprei 150 no cartão Santander")).toMatch(
    /cartão|cartao|encontrei|qual/i,
  );
  expect(await send(page, "deixa pra lá")).toMatch(/cancel|não registrei|nao registrei|alterado/i);
  expect(await send(page, "Nubank")).toMatch(
    /pendente|nenhuma|não|nao|fatura|análise por IA|analise por IA/i,
  );
  expect(await ids("transactions")).toEqual(before);
  before = await ids("transactions");
  expect(await send(page, "Gastei 65 no restaurante")).toMatch(/como você pagou|como voce pagou/i);
  expect(await send(page, "esquece isso")).toMatch(/cancel|não registrei|nao registrei/i);
  expect(await send(page, "Pix")).toMatch(
    /não|nao|pendente|nenhuma|fatura|análise por IA|analise por IA/i,
  );
  expect(await ids("transactions")).toEqual(before);
  for (const phrase of [
    "Quero guardar 2000 para uma viagem",
    "Todo dia 15 pago 80 de internet",
    "Gastei 120 no mercado",
  ]) {
    const contextBefore = await ids("transactions");
    await send(page, phrase);
    if (phrase.includes("Gastei")) expect(await ids("transactions")).toEqual(contextBefore);
  }

  // Cross-check visual em desktop e mobile (somente leitura).
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const route of ["/dashboard", "/historico", "/agenda", "/orcamentos", "/metas", "/chat"])
      await page.goto(route);
    await page.goto("/dashboard");
    await expect(page.locator("body")).toContainText(/Dashboard|Resumo|Disponível|disponível/i);
  }
});

test.afterAll(
  async () => {
    if (!auth) return;
    for (const table of [
      "card_settlements",
      "transactions",
      "commitments",
      "goals",
      "category_budgets",
      "chat_messages",
    ]) {
      const created = delta(baseline.get(table)!, await ids(table));
      if (created.length) await rest(`${table}?id=in.(${created.join(",")})`, { method: "DELETE" });
    }
    for (const table of [
      "transactions",
      "commitments",
      "card_settlements",
      "goals",
      "category_budgets",
      "chat_messages",
    ])
      expect(await ids(table)).toEqual(baseline.get(table));
    console.info("[ZEN_FULL_HUMAN_PHRASES]", JSON.stringify(phrases));
  },
  { timeout: 180_000 },
);
