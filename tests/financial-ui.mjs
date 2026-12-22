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
    if (path.endsWith("/transactions") && req.method === "POST") {
      writes.push(p);
      console.log("Transaction", p.description, p.amount, p.payment_method);
      value = { id: user.id };
    }
    if (path.startsWith("/auth/")) value = user;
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
  await page.close();
} finally {
  await browser.close();
  server.kill();
  auth.close();
}
