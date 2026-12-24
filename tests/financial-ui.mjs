import assert from "node:assert/strict";
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import http from "node:http";
const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "local@example.invalid",
  role: "authenticated",
  app_metadata: {},
  user_metadata: {},
};
// Isolated fixture. Run with the placeholder Vite settings from CI.
const writes = [];
const manualAttempts = [];
const turns = [];
const payments = [];
const deletes = [];
const restoreRequests = [];
let chatFixture = false;
let dashboardFixture = false;
let invoiceAmount = 100;
const expense = {
  id: user.id,
  row_version: "00000000-0000-4000-8000-000000000002",
  category: "Mercado",
  kind: "expense",
  amount: 100,
  description: "Mercado",
  occurred_at: "2026-08-15",
};

let revision = 1;

let fail = true,
  drop = true,
  offline = false;
const keys = new Set();
const goal = {
  id: user.id,
  user_id: user.id,
  title: "Viagem",
  target_amount: 100,
  saved_amount: 50,
  completed: false,
  created_at: "2026-12-20T12:00:00Z",
};
const auth = http
  .createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    let body = "";
    for await (const chunk of req) body += chunk;
    const p = JSON.parse(body || "{}");
    let value = [];
    if (path.endsWith("/chat_messages")) {
      if (req.method === "POST") turns.unshift(p);
      else value = turns;
    }
    if (chatFixture && path.endsWith("/credit_cards"))
      value = [{ id: user.id, name: "XP", active: true, closing_day: 20, due_day: 28 }];
    if (dashboardFixture && path.endsWith("/transactions")) {
      const range = new URL(req.url, "http://localhost").searchParams.getAll("occurred_at");
      const start = range.find((s) => s.startsWith("gte."))?.slice(4);
      const month = new Intl.DateTimeFormat("sv-SE", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
      }).format(new Date());
      if (start)
        value = [{ ...expense, amount: start.startsWith(month) ? 50 : 100, occurred_at: start }];
    }
    if (chatFixture && path.endsWith("/transactions")) {
      if (req.method === "GET")
        value = [
          {
            ...expense,
            amount: invoiceAmount,
            card_id: user.id,
            billing_due_date: "2026-08-28",
            payment_method: "credit_card",
          },
        ];
      if (req.method === "DELETE") {
        deletes.push(new URL(req.url, "http://localhost").searchParams);
        value = expense;
      }
    }
    if (path.endsWith("/cash_balance_totals")) value = { status: "NOT_CONFIGURED" };
    if (path.endsWith("/invoice_balances")) {
      value = [
        {
          card_id: user.id,
          name: "XP",
          active: true,
          due: "2026-08-28",
          gross: invoiceAmount,
          paid: 0,
          quantity: 1,
        },
      ];
    }
    if (path.endsWith("/record_card_invoice_payment")) {
      payments.push(p);
      if (!chatFixture && payments.length === 1) {
        res.statusCode = 503;
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ message: "response lost" }));
      }
      const amount = p.p_requested_amount ?? invoiceAmount;
      value = {
        settlementId: user.id,
        acceptedAmount: amount,
        gross: invoiceAmount,
        paid: amount,
        remaining: invoiceAmount - amount,
        overpaid: 0,
        status: amount === invoiceAmount ? "PAID" : "PARTIALLY_PAID",
      };
    }
    if (path.endsWith("/create_chat_transaction")) {
      if (p.p_operation.startsWith("manual:")) {
        manualAttempts.push(p);
        if (manualAttempts.length === 1) {
          res.statusCode = 503;
          res.setHeader("Content-Type", "application/json");
          return res.end(JSON.stringify({ message: "response lost" }));
        }
      } else writes.push({ ...p.p_transaction, operation: p.p_operation });
      value = user.id;
    }
    if (path.endsWith("/transactions") && req.method === "POST") {
      writes.push(p);
      console.log("Transaction", p.description, p.amount, p.payment_method);
      value = { id: user.id };
    }
    if (path.startsWith("/auth/")) value = user;
    if (path.endsWith("/restore_financial_backup")) {
      restoreRequests.push(p);
      value = {
        revision: "1:fixture",
        added: 1,
        skipped: 0,
        counts: { goals: 1 },
        applied: p.p_revision === "1:fixture",
      };
    }
    if (path.endsWith("/finance_revision")) value = String(revision);
    if (path.endsWith("/financial_history_page")) {
      const rows = Array.from({ length: 201 }, (_, i) => ({
        id: "tx" + i,
        description: "Teste " + i,
        amount: 1,
        kind: "expense",
        category: "Outros",
        occurred_at: "2026-12-22",
        historyType: "transaction",
      })).filter((r) => r.description.includes(p.p_search));
      value = {
        count: rows.length,
        total: -rows.length,
        items: rows.slice(p.p_offset, p.p_offset + 200),
      };
    }
    if (path.endsWith("/goals")) {
      if (offline) {
        res.statusCode = 400;
        value = { message: "offline" };
      } else value = [goal];
    }
    if (path.endsWith("/adjust_goal_balance")) {
      if (!p.p_operation.startsWith("form:") || p.p_delta !== 50) throw Error("invalid goal key");
      if (!keys.has(p.p_operation)) {
        keys.add(p.p_operation);
        goal.saved_amount += p.p_delta;
      }
      if (drop) {
        drop = false;
        res.statusCode = 503;
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ message: "response lost" }));
      }
      goal.completed = true;
      value = { status: "ok", goal, replayed: false };
    }
    if (path.endsWith("/commitments") && fail) {
      res.statusCode = 400;
      value = { message: "offline" };
    }
    res.setHeader("Content-Type", "application/json");
    if (Array.isArray(value)) res.setHeader("Content-Range", "*/" + value.length);
    res.end(JSON.stringify(value));
  })
  .listen(53117, "127.0.0.1");
const port = 3538;
const origin = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, [".output/server/index.mjs"], {
  env: {
    ...process.env,
    AI_PROVIDER: "disabled",
    PARTIAL_SETTLEMENT_SCHEMA_ENABLED: "true",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_ci_placeholder",
    HOST: "127.0.0.1",
    PORT: "" + port,
    SUPABASE_URL: "http://127.0.0.1:53117",
    CSRF_TRUSTED_ORIGINS: origin,
  },
  stdio: "inherit",
  windowsHide: true,
});
const browser = await chromium.launch({
  ...(process.env.CI ? {} : { channel: "chrome" }),
  headless: true,
});
try {
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const res = await fetch(origin + "/auth");
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* waiting for server startup */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw new Error("Local server did not become ready on " + origin);

  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    serviceWorkers: "block",
  });
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(origin)) return route.continue();
    if (url.includes("example.supabase.co/auth"))
      return route.fulfill({ json: user, headers: { "access-control-allow-origin": "*" } });
    return route.abort();
  });
  page.on("pageerror", (e) => console.log("error", e.message.slice(0, 110)));
  page.on("response", (r) => {
    if (r.status() >= 400) console.log("status", r.status(), r.url().split("?")[0]);
  });
  const exp = Math.ceil(Date.now() / 1000) + 3600;
  const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
  const session = {
    user,
    expires_at: exp,
    expires_in: 3600,
    refresh_token: "mock",
    access_token: [
      b64({ alg: "HS256", typ: "JWT" }),
      b64({ sub: user.id, exp, role: "authenticated" }),
      "dGVzdA",
    ].join("."),
  };
  await page.addInitScript(
    (s) => localStorage.setItem("sb-example-auth-token", JSON.stringify(s)),
    session,
  );
  page.setDefaultTimeout(16000);
  await page.addInitScript(() => {
    const AudioElement = window.Audio;
    window.registerPlays = 0;
    window.Audio = class extends AudioElement {
      constructor(src) {
        super(src);
        if (src === "/sounds/caixa-registradora.mp3") {
          this.addEventListener("playing", () => window.registerPlays++);
          window.registerPlayer = this;
        }
      }
    };
  });
  await page.goto(origin + "/perfil");
  const sound = page.getByRole("switch", { name: "Som de caixa registradora" });
  await sound.waitFor();
  assert.equal(await sound.isChecked(), false);
  const pushSound = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const { port1, port2 } = new MessageChannel();
          const timeout = setTimeout(() => resolve("timeout"), 1500);
          port1.onmessage = (event) => {
            clearTimeout(timeout);
            port1.close();
            resolve(event.data);
          };
          navigator.serviceWorker.dispatchEvent(
            new MessageEvent("message", {
              origin: location.origin,
              data: { type: "bolsozen:push-sound", deadline: Date.now() + 500 },
              ports: [port2],
            }),
          );
        }),
    );
  assert.equal(await pushSound(), false);
  await page.getByRole("button", { name: "Ouvir exemplo" }).click();
  await page.waitForFunction(() => window.registerPlays === 1 && window.registerPlayer.ended);
  assert.equal(await sound.isChecked(), false);
  await sound.click();
  await page.waitForFunction(() => window.registerPlays === 2 && window.registerPlayer.ended);
  assert.equal(await pushSound(), true);
  await page.waitForFunction(() => window.registerPlays === 3);
  await page.reload();
  assert.equal(await sound.isChecked(), true);
  console.log("PASS notification sound preview, opt-in, foreground push and reload");
  await page.goto(origin + "/historico");
  await page.getByText(/Saldo do período:.*201/).waitFor();
  revision++;
  await page.getByRole("button", { name: "Carregar mais" }).click();
  await page.getByRole("button", { name: "Atualizar histórico" }).click();
  await page.getByRole("button", { name: "Carregar mais" }).click();
  await page.getByText("Teste 200", { exact: true }).waitFor();
  await page.getByLabel("Buscar no histórico").fill("Teste 200");
  await page.getByText("Teste 199", { exact: true }).waitFor({ state: "hidden" });
  await page.getByText("Teste 200", { exact: true }).waitFor();
  console.log("PASS history total, paging and search");
  await page.getByRole("button", { name: "Novo", exact: true }).click();
  await page.getByPlaceholder("Ex: Mercado da semana").fill("Supermercado");
  const amountInput = page.getByPlaceholder("45,00");
  await amountInput.fill("12.34,56");
  const saveManual = page.getByRole("button", { name: "Salvar", exact: true });
  await saveManual.click();
  await page
    .getByText(/Use um valor positivo/)
    .first()
    .waitFor();
  assert.equal(manualAttempts.length, 0);
  await amountInput.fill("50,00");
  await saveManual.click();
  const retryManual = page.getByRole("button", { name: "Confirmar o mesmo lançamento" });
  await retryManual.waitFor();
  assert.equal(await page.evaluate(() => window.registerPlays), 0);
  await page.reload();
  await retryManual.click();
  await page.getByText("Lançamento registrado.").first().waitFor();
  await page.waitForFunction(() => window.registerPlays === 1);
  assert.equal(manualAttempts.length, 2);
  assert.equal(manualAttempts[0].p_transaction.amount, 50);
  assert.deepEqual(manualAttempts[0], manualAttempts[1]);
  console.log("PASS manual validation and retry after reload");
  await page.goto(origin + "/metas");
  await page.getByRole("button", { name: /50,00/ }).first().click();
  await page.getByRole("button", { name: "Confirmar o mesmo aporte" }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Confirmar o mesmo aporte" }).click();
  await page.getByText("Conquistada", { exact: true }).waitFor();
  console.log("Goal after ambiguous failure + retry", keys.size, goal.saved_amount);
  offline = true;
  await page.reload();
  page.setDefaultTimeout(35000);
  await page.getByText(/Não consegui atualizar suas metas/).waitFor();
  if (await page.getByText(/Nenhuma meta ainda/).count()) throw Error("False empty state");
  offline = false;
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await page.getByText("Viagem", { exact: true }).first().waitFor();
  console.log("PASS goals retry");
  await page.goto(origin + "/agenda");
  const retry = page.getByRole("button", { name: "Tentar novamente" });
  await retry.waitFor();
  fail = false;
  await retry.click();
  await page.getByText(/Você ainda não tem compromissos/).waitFor();
  console.log("PASS agenda retry");
  await page.goto(origin + "/chat");
  await page.getByLabel("Mensagem para o Zen").fill("Quanto gastei no Pix nos últimos 7 dias?");
  await page.locator("button[type=submit]:enabled").first().click();
  await page
    .getByText(/Você gastou.*0,00.*últimos 7 dias/)
    .first()
    .waitFor();
  if (writes.length || keys.size !== 1 || goal.saved_amount !== 100)
    throw Error("Unexpected financial write");
  console.log("PASS no insert in chat and only one goal contribution");
  assert.equal(await page.evaluate(() => window.registerPlays), 0);
  await page.getByLabel("Mensagem para o Zen").fill("Gastei 12 reais no Pix");
  await page.locator("button[type=submit]:enabled").first().click();
  await page
    .getByText(/Registrei seu gasto/)
    .first()
    .waitFor();
  await page.waitForFunction(() => window.registerPlays === 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].amount, 12);
  writes.length = 0;
  console.log("PASS chat plays the cash register only after a confirmed transaction");
  await page.waitForLoadState("networkidle");
  dashboardFixture = true;
  await page.goto(origin + "/dashboard");
  const comparison = page.getByRole("region", { name: "Comparação mensal" });
  await comparison.getByText(/até o dia/).waitFor();
  await comparison.getByText(/Déficit caiu 50%/).waitFor();
  await page.getByRole("button", { name: "Ocultar valores" }).click();
  assert(!/50,00/.test(await comparison.innerText()));
  await page.getByRole("button", { name: "Mostrar valores" }).click();
  assert(/50,00/.test(await comparison.innerText()));
  await comparison.getByRole("button", { name: "Mês inteiro" }).click();
  await comparison.getByRole("heading", { name: /inteiro/ }).waitFor();
  await comparison.getByRole("button", { name: "Mesmo período" }).click();
  await comparison.getByText(/até o dia/).waitFor();
  console.log("PASS dashboard comparison switch");
  const openInvoice = page.getByRole("button", { name: "Registrar pagamento" });
  const fullPayment = page.getByRole("button", { name: /Pagar.*100,00.*restantes/ });
  await openInvoice.click();
  await fullPayment.click();
  await page.getByText(/Confira o Histórico antes de tentar outro pagamento/).waitFor();
  await page.waitForLoadState("networkidle");
  await page.reload();
  await openInvoice.click();
  await page.getByText(/Existe uma tentativa sem confirmação/).waitFor();
  await fullPayment.click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(payments.length, 2);
  assert.equal(payments[0].p_expected_remaining, 100);
  assert.deepEqual(payments[0], payments[1]);
  payments.length = 0;
  console.log("PASS dashboard preserves confirmed remaining amount and key after reload");
  await page.waitForLoadState("networkidle");
  await page.goto(origin + "/perfil");
  await sound.click();
  assert.equal(await sound.isChecked(), false);
  assert.equal(await pushSound(), false);
  await page.getByRole("button", { name: /Restaurar backup/ }).click();
  const file = page.getByLabel("Arquivo JSON");
  const confirmRestore = page.getByRole("button", { name: "Confirmar restauração" });
  await file.setInputFiles({
    name: "bad.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await page.getByText(/Arquivo incompleto/).waitFor();
  assert(await confirmRestore.isDisabled());
  const backup = {
    version: 1,
    owner_id: user.id,
    exported_at: new Date().toISOString(),
    profile: null,
    notification_preferences: null,
    cash_balance_settings: null,
    goals: [goal],
    transactions: [],
    credit_cards: [],
    commitments: [],
    card_budgets: [],
    category_budgets: [],
    card_settlements: [],
    counts: {
      goals: 1,
      transactions: 0,
      credit_cards: 0,
      commitments: 0,
      card_budgets: 0,
      category_budgets: 0,
      card_settlements: 0,
    },
  };
  await file.setInputFiles({
    name: "backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await page.getByText(/1 registro para adicionar/).waitFor();
  assert.equal(restoreRequests.length, 1);
  assert.equal(restoreRequests[0].p_revision, undefined);
  await confirmRestore.click();
  await page.getByText(/Restauração concluída/).waitFor();
  assert.equal(restoreRequests.length, 2);
  assert.equal(restoreRequests[1].p_revision, "1:fixture");
  assert.deepEqual(restoreRequests[1].p_backup, backup);
  console.log("PASS restore rejects malformed files and waits for explicit confirmation");
  await page.close();

  // Exercise the production route, including serialization of pending confirmations.
  dashboardFixture = false;
  chatFixture = true;
  const send = async (text, id = crypto.randomUUID()) => {
    const res = await fetch(origin + "/api/chat", {
      method: "POST",
      headers: {
        origin,
        authorization: "Bearer " + session.access_token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ messages: [{ role: "user", id, parts: [{ type: "text", text }] }] }),
    });
    assert.equal(res.status, 200);
    const response = await res.text();
    assert.match(response, /text-delta/);
    return response;
  };
  await send("Não confirmo, não apague meu último gasto");
  await send("Não recebi 400 reais");
  await send("Não gastei 20 reais no Pix");
  assert.equal(writes.length, 0);
  assert.equal(deletes.length, 0);
  await send("Apague meu último gasto");
  await send("Não confirmo, não apague meu último gasto");
  await send("sim");
  assert.equal(deletes.length, 0);
  await send("Apague meu último gasto");
  await send("Confirmo excluir o gasto de Mercado de R$ 100,00.");
  await send("sim");
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].get("id"), "eq." + expense.id);
  assert.equal(deletes[0].get("row_version"), "eq." + expense.row_version);
  await send("Recebi R$1234,56 de salário", "salary");
  await send("Recebi R$1234,56 de salário", "salary");
  assert.deepEqual(
    writes.map((w) => [w.amount, w.operation]),
    [
      [1234.56, "chat:salary"],
      [1234.56, "chat:salary"],
    ],
  );
  await send("Paguei 20 reais da fatura XP de agosto");
  await send("Recebi 500 reais");
  await send("sim");
  await send("Paguei a fatura XP de agosto");
  invoiceAmount = 150;
  await send("sim");
  assert.equal(payments.length, 0);
  await send("Paguei 50 da fatura XP de agosto de 2026");
  await send("sim");
  assert.equal(payments.length, 1);
  assert.equal(payments[0].p_requested_amount, 50);
  await send("Paguei o restante da fatura do XP de agosto");
  await send("sim");
  assert.equal(payments.length, 2);
  assert.equal(payments[1].p_expected_remaining, 150);
  console.log("PASS chat writes, negation, versioned deletion and invoice confirmations");

  const beforePurchase = writes.length;
  assert.doesNotMatch(await send("Comprei 2 cafés no Pix"), /"movementConfirmed":true/);
  assert.equal(writes.length, beforePurchase);
  assert.match(await send("18,50"), /"movementConfirmed":true/);
  assert.equal(writes.length, beforePurchase + 1);
  assert.equal(writes.at(-1).amount, 18.5);
  assert.equal(writes.at(-1).payment_method, "pix");
  console.log("PASS product quantity waits for a price and records the answer once");
} finally {
  await browser.close();
  server.kill();
  auth.close();
}
