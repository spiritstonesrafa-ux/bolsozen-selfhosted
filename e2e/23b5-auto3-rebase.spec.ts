import { expect, test, type Page } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

type Auth = { accessToken: string; userId: string };
type Transaction = {
  id: string;
  kind: string;
  amount: number;
  category: string;
  payment_method: string | null;
  card_id: string | null;
};
type Commitment = {
  id: string;
  commitment_type: string;
  amount: number;
  installment_total: number | null;
  installment_total_amount: number | null;
  payment_method: string | null;
  card_id: string | null;
};
type Card = { id: string; name: string; active: boolean };

const ready = hasE2ECredentials();
test.skip(!ready, "Defina as credenciais E2E para executar a AUTO.3.");
test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

const createdTransactionIds: string[] = [];
const createdCommitmentIds: string[] = [];
let auth: Auth;
let initialTransactionIds = new Set<string>();
let initialCommitmentIds = new Set<string>();
let initialChatMessageIds = new Set<string>();
let initialCards: Card[] = [];
let controlCard: Card;
let activePage: Page;

function config(): { url: string; key: string } {
  const url =
    process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Configuração pública Supabase E2E ausente.");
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
  if (!response.ok) throw new Error(`Autenticação E2E falhou: HTTP ${response.status}`);
  const data = (await response.json()) as { access_token?: string; user?: { id?: string } };
  if (!data.access_token || !data.user?.id) throw new Error("Sessão E2E inválida.");
  return { accessToken: data.access_token, userId: data.user.id };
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
  if (!response.ok) throw new Error(`REST E2E falhou: HTTP ${response.status} em ${path}`);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

async function transactions(): Promise<Transaction[]> {
  return rest<Transaction[]>("transactions?select=id,kind,amount,category,payment_method,card_id");
}

async function commitments(): Promise<Commitment[]> {
  return rest<Commitment[]>(
    "commitments?select=id,commitment_type,amount,installment_total,installment_total_amount,payment_method,card_id",
  );
}

async function chatMessageIds(): Promise<string[]> {
  const rows = await rest<Array<{ id: string }>>("chat_messages?select=id");
  return rows.map((row) => row.id);
}

async function waitForTransaction(before: Set<string>): Promise<Transaction[]> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const rows = (await transactions()).filter((row) => !before.has(row.id));
    if (rows.length) return rows;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return (await transactions()).filter((row) => !before.has(row.id));
}

async function waitForCommitment(before: Set<string>): Promise<Commitment[]> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const rows = (await commitments()).filter((row) => !before.has(row.id));
    if (rows.length) return rows;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return (await commitments()).filter((row) => !before.has(row.id));
}

type ChatMessage = {
  role: "user" | "assistant";
  text: string;
};

async function sendChatApi(messages: ChatMessage[]): Promise<string> {
  if (!activePage) throw new Error("A página real do AUTO.3 ainda não foi inicializada.");
  const latestUser = [...messages].reverse().find((message) => message.role === "user");
  if (!latestUser) throw new Error("A conversa real precisa de uma mensagem de usuário.");
  return sendChatMessage(activePage, latestUser.text);
}

function user(text: string): ChatMessage {
  return { role: "user", text };
}

function assistant(text: string): ChatMessage {
  return { role: "assistant", text };
}

async function runCreate(
  id: string,
  input: string,
  expected: Partial<Transaction> & { amount: number },
): Promise<Transaction> {
  const before = await transactions();
  let reply = await sendChatApi([user(input)]);
  const askedPayment = /como você pagou|pode ser pix|pode ser.*dinheiro/i.test(reply);
  if (askedPayment) reply = await sendChatMessage(activePage, "Pix");
  expect(reply).not.toMatch(/não consegui|não encontrei o cartão|análise por IA está desativada/i);
  const created = await waitForTransaction(new Set(before.map((row) => row.id)));
  expect(created, `${id}: nenhuma transação criada`).toHaveLength(1);
  const row = created[0]!;
  createdTransactionIds.push(row.id);
  expect(Number(row.amount)).toBe(expected.amount);
  for (const [key, value] of Object.entries(expected)) {
    if (key === "payment_method" && value === null && askedPayment) continue;
    if (key !== "amount" && value !== undefined) expect(row[key as keyof Transaction]).toBe(value);
  }
  console.info(`[AUTO3_CASE] id=${id} transaction_delta=${created.length}`);
  return row;
}

async function resetRealConversation(page: Page): Promise<void> {
  for (const id of (await chatMessageIds()).filter((value) => !initialChatMessageIds.has(value))) {
    await rest(
      `chat_messages?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
      {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      },
    );
  }
  await page.goto("/chat");
  await expect(page.getByLabel("Mensagem para o Zen")).toBeVisible();
}

test.beforeAll(async () => {
  auth = await authenticate();
  const [tx, comm, messages, cards] = await Promise.all([
    transactions(),
    commitments(),
    chatMessageIds(),
    rest<Card[]>("credit_cards?select=id,name,active"),
  ]);
  initialTransactionIds = new Set(tx.map((row) => row.id));
  initialCommitmentIds = new Set(comm.map((row) => row.id));
  initialChatMessageIds = new Set(messages);
  initialCards = cards;
  controlCard = cards.find((card) => card.active)!;
  if (!controlCard) throw new Error("A conta E2E não possui cartão ativo.");
});

test.afterAll(async () => {
  for (const id of createdTransactionIds) {
    await rest(
      `transactions?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
      {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      },
    );
  }
  for (const id of createdCommitmentIds) {
    await rest(
      `commitments?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
      {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      },
    );
  }
  for (const id of (await chatMessageIds()).filter((value) => !initialChatMessageIds.has(value))) {
    await rest(
      `chat_messages?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
      {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      },
    );
  }
  const [finalTransactions, finalCommitments, finalMessages, finalCards] = await Promise.all([
    transactions(),
    commitments(),
    chatMessageIds(),
    rest<Card[]>("credit_cards?select=id,name,active"),
  ]);
  expect(finalTransactions.map((row) => row.id).sort()).toEqual([...initialTransactionIds].sort());
  expect(finalCommitments.map((row) => row.id).sort()).toEqual([...initialCommitmentIds].sort());
  expect(finalMessages.sort()).toEqual([...initialChatMessageIds].sort());
  expect(finalCards).toEqual(initialCards);
  console.info(
    `[AUTO3_CLEANUP] initial_transactions=${initialTransactionIds.size} final_transactions=${finalTransactions.length} initial_commitments=${initialCommitmentIds.size} final_commitments=${finalCommitments.length} residue=0`,
  );
});

test("23B5-AUTO.3 — clarification, installments e edição contextual", async ({ page }) => {
  activePage = page;
  await login(page);
  await test.step("B5A3-R01 clarification", async () => {
    const before = await transactions();
    const original = user("Comprei uma coisa no mercado");
    const firstReply = await sendChatApi([original]);
    expect(firstReply).toMatch(/qual foi o valor/i);
    expect((await transactions()).length - before.length).toBe(0);
    const row = await (async () => {
      const before = await transactions();
      const reply = await sendChatApi([
        original,
        assistant(firstReply),
        user("foi 80 reais no Pix"),
      ]);
      expect(reply).toMatch(/R\$|80/);
      const created = await waitForTransaction(new Set(before.map((item) => item.id)));
      expect(created).toHaveLength(1);
      const createdRow = created[0]!;
      createdTransactionIds.push(createdRow.id);
      return createdRow;
    })();
    expect(row).toMatchObject({
      amount: 80,
      category: "Mercado",
      payment_method: "pix",
      card_id: null,
    });
    expect(row.kind).toBe("expense");
    await resetRealConversation(page);
  });

  for (const [id, input, amount, total, totalAmount, paymentMethod, cardId] of [
    [
      "B5A3-R02",
      `Comprei por 600 em 6 vezes no cartão ${controlCard.name}`,
      100,
      6,
      600,
      "credit_card",
      controlCard.id,
    ],
    ["B5A3-R03", "Gastei 1200 em 12x", 100, 12, 1200, null, null],
  ] as const) {
    await test.step(id, async () => {
      const before = await commitments();
      const beforeTransactions = await transactions();
      const reply = await sendChatApi([user(input)]);
      expect(reply).toMatch(/parcelamento|parcelas/i);
      const created = await waitForCommitment(new Set(before.map((row) => row.id)));
      expect(created).toHaveLength(1);
      const row = created[0]!;
      createdCommitmentIds.push(row.id);
      expect(row).toMatchObject({
        commitment_type: "installment",
        amount,
        installment_total: total,
        installment_total_amount: totalAmount,
        payment_method: paymentMethod,
        card_id: cardId,
      });
      const createdTransactions = (await transactions()).filter(
        (item) => !new Set(beforeTransactions.map((entry) => entry.id)).has(item.id),
      );
      expect(createdTransactions).toHaveLength(1);
      createdTransactionIds.push(createdTransactions[0]!.id);
      await resetRealConversation(page);
    });
  }

  const amountEdit = await test.step("B5A3-R04 edição de valor", () =>
    runCreate("B5A3-R04-create", "Gastei 73 reais no lazer", {
      amount: 73,
      category: "Lazer",
      payment_method: null,
      card_id: null,
    }));
  await test.step("B5A3-R04", async () => {
    const before = await transactions();
    const reply = await sendChatApi([
      user("Gastei 73 reais no lazer"),
      assistant("Registrei seu gasto de R$ 73,00 em Lazer."),
      user("na verdade foram 80"),
    ]);
    expect(reply).toMatch(/80,00|80/);
    const after = await transactions();
    expect(after).toHaveLength(before.length);
    expect(after.find((row) => row.id === amountEdit.id)).toMatchObject({ amount: 80 });
    await resetRealConversation(page);
  });

  const categoryEdit = await runCreate("B5A3-R05-create", "Gastei 74 reais no lazer", {
    amount: 74,
    category: "Lazer",
    payment_method: null,
    card_id: null,
  });
  await test.step("B5A3-R05", async () => {
    const before = await transactions();
    const reply = await sendChatApi([
      user("Gastei 74 reais no lazer"),
      assistant("Registrei seu gasto de R$ 74,00 em Lazer."),
      user("era alimentação, não lazer"),
    ]);
    expect(reply).toMatch(/Alimenta[cç][aã]o/i);
    const after = await transactions();
    expect(after).toHaveLength(before.length);
    expect(after.find((row) => row.id === categoryEdit.id)).toMatchObject({
      category: "Alimentação",
    });
    await resetRealConversation(page);
  });

  const paymentEdit = await runCreate(
    "B5A3-R06-create",
    `Gastei 75 reais no cartão ${controlCard.name}`,
    { amount: 75, category: "Outros", payment_method: "credit_card", card_id: controlCard.id },
  );
  await test.step("B5A3-R06", async () => {
    const before = await transactions();
    const reply = await sendChatApi([
      user(`Gastei 75 reais no cartão ${controlCard.name}`),
      assistant("Registrei seu gasto de R$ 75,00."),
      user("foi no Pix, não no cartão"),
    ]);
    expect(reply).toMatch(/atualizei|pix/i);
    const after = await transactions();
    expect(after).toHaveLength(before.length);
    expect(after.find((row) => row.id === paymentEdit.id)).toMatchObject({
      payment_method: "pix",
      card_id: null,
    });
    await resetRealConversation(page);
  });
});
