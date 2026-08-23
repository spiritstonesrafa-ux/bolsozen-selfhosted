import crypto from "node:crypto";

import { loadE2EEnv } from "./env";

export const RESET_CONFIRMATION = "I_UNDERSTAND_FULL_E2E_RESET";
export const RESET_ORDER = [
  "card_settlements",
  "transactions",
  "card_budgets",
  "commitments",
  "chat_messages",
  "push_subscriptions",
  "notification_preferences",
  "category_budgets",
  "goals",
  "cash_balance_settings",
] as const;
export const SNAPSHOT_TABLES = ["profiles", ...RESET_ORDER] as const;

type Auth = { accessToken: string; userId: string; email: string };
type Row = Record<string, unknown>;
export type IsolationGuards = {
  accountPurpose: string;
  allowedEmail: string;
  allowedUserId: string;
  resetConfirmation: string;
  environment: string;
  workers: string;
  lockAcquired: boolean;
  sessionEmail: string;
  sessionUserId: string;
};

export function assertIsolationGuards(g: IsolationGuards): void {
  if (g.accountPurpose !== "dedicated_test_only") throw new Error("E2E_ACCOUNT_PURPOSE inválido.");
  if (g.resetConfirmation !== RESET_CONFIRMATION) throw new Error("Autorização de reset inválida.");
  if (g.environment !== "e2e-local") throw new Error("Ambiente E2E não confirmado.");
  if (g.workers !== "1") throw new Error("O harness E2E exige workers=1.");
  if (!g.lockAcquired) throw new Error("Shared account lock não adquirido.");
  if (!g.allowedEmail || g.sessionEmail !== g.allowedEmail)
    throw new Error("Allowlist de e-mail divergente.");
  if (!g.allowedUserId || g.sessionUserId !== g.allowedUserId)
    throw new Error("Allowlist de user_id divergente.");
  if (!g.sessionUserId) throw new Error("Sessão E2E sem user_id.");
}

function config() {
  loadE2EEnv();
  const url =
    process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY;
  const email = process.env.E2E_TEST_EMAIL;
  const password = process.env.E2E_TEST_PASSWORD;
  if (!url || !key || !email || !password) throw new Error("Configuração E2E incompleta.");
  return { url: url.replace(/\/$/, ""), key, email, password };
}

async function authenticate(): Promise<Auth> {
  const c = config();
  const response = await fetch(`${c.url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: c.key, "Content-Type": "application/json" },
    body: JSON.stringify({ email: c.email, password: c.password }),
  });
  if (!response.ok) throw new Error(`Autenticação E2E falhou (${response.status}).`);
  const data = (await response.json()) as {
    access_token?: string;
    user?: { id?: string; email?: string };
  };
  if (!data.access_token || !data.user?.id || data.user.email !== c.email)
    throw new Error("Identidade da sessão E2E divergente.");
  return { accessToken: data.access_token, userId: data.user.id, email: data.user.email };
}

async function rest(
  auth: Auth,
  table: string,
  query = "",
  init: RequestInit = {},
): Promise<Response> {
  const c = config();
  return fetch(`${c.url}/rest/v1/${table}${query}`, {
    ...init,
    headers: {
      apikey: c.key,
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Row)
        .filter(
          ([key]) =>
            !/^(created_at|updated_at|paid_at|activated_at|last_seen_at|sent_at|last_attempt_at)$/.test(
              key,
            ),
        )
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item)]),
    );
  if (typeof value === "number") return Number(value.toFixed(2));
  return value;
}

export function canonicalHash(snapshot: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical(snapshot)))
    .digest("hex");
}

export async function authenticateForIsolation(): Promise<Auth> {
  return authenticate();
}

export async function readOwnedRows(auth: Auth, table: string, select = "*"): Promise<Row[]> {
  const response = await rest(
    auth,
    table,
    `?select=${encodeURIComponent(select)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
  );
  if (!response.ok) throw new Error(`Leitura E2E falhou em ${table} (${response.status}).`);
  return (await response.json()) as Row[];
}

export async function readOwnedCards(auth: Auth): Promise<Row[]> {
  return readOwnedRows(auth, "credit_cards", "id,user_id,name,active,closing_day,due_day");
}

export async function snapshot(auth: Auth): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {
    user_id_hash: crypto.createHash("sha256").update(auth.userId).digest("hex").slice(0, 16),
  };
  for (const table of SNAPSHOT_TABLES) {
    const query =
      table === "profiles"
        ? `?select=id,display_name,theme&id=eq.${encodeURIComponent(auth.userId)}`
        : `?select=*&user_id=eq.${encodeURIComponent(auth.userId)}`;
    const response = await rest(auth, table, query);
    if (!response.ok) throw new Error(`Snapshot falhou em ${table} (${response.status}).`);
    const rows = (await response.json()) as Row[];
    result[table] = canonical(rows);
    result[`${table}_count`] = rows.length;
  }
  return result;
}

export async function assertResetDeleteCapability(auth: Auth): Promise<void> {
  for (const table of RESET_ORDER) {
    const filter =
      table === "cash_balance_settings"
        ? `user_id=eq.00000000-0000-0000-0000-000000000000`
        : `id=eq.00000000-0000-0000-0000-000000000000&user_id=eq.${encodeURIComponent(auth.userId)}`;
    const response = await rest(auth, table, `?${filter}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
    if (!response.ok)
      throw new Error(`Ownership/delete não comprovado em ${table} (${response.status}).`);
  }
}

export async function assertCardFixturePool(auth: Auth): Promise<void> {
  const expected = (process.env.E2E_CARD_FIXTURE_IDS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .sort();
  if (!expected.length) throw new Error("Pool de fixtures de cartão não configurada.");
  const cards = await readOwnedCards(auth);
  const actual = cards.map((card) => String(card.id)).sort();
  if (actual.join(",") !== expected.join(","))
    throw new Error("Pool de fixtures de cartão divergente.");
  for (const card of cards) {
    if (card.user_id !== auth.userId) throw new Error("Ownership de fixture de cartão divergente.");
  }
}

function canonicalCardState(): Row[] {
  const encoded = process.env.E2E_CARD_FIXTURE_STATE_B64;
  if (!encoded) throw new Error("Estado canônico dos cartões não configurado.");
  const state = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as Row[];
  if (!Array.isArray(state) || !state.length)
    throw new Error("Estado canônico dos cartões inválido.");
  return state;
}

export async function restoreCardFixtures(auth: Auth): Promise<void> {
  await assertCardFixturePool(auth);
  for (const card of canonicalCardState()) {
    if (card.user_id !== auth.userId)
      throw new Error("Estado canônico de cartão com ownership divergente.");
    const response = await rest(
      auth,
      "credit_cards",
      `?id=eq.${encodeURIComponent(String(card.id))}&user_id=eq.${encodeURIComponent(auth.userId)}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          name: card.name,
          active: card.active,
          closing_day: card.closing_day,
          due_day: card.due_day,
        }),
      },
    );
    if (!response.ok) throw new Error(`Restauração de fixture falhou (${response.status}).`);
    const rows = (await response.json()) as Row[];
    if (rows.length !== 1)
      throw new Error("Restauração de fixture não confirmou exatamente um cartão.");
  }
}

async function assertNonDeletableOperationalTablesEmpty(auth: Auth): Promise<void> {
  const deliveries = await readOwnedRows(auth, "notification_deliveries", "id");
  if (deliveries.length !== 0)
    throw new Error("notification_deliveries possui dados e não tem DELETE autenticado.");
}

export async function assertCardDeleteForbidden(auth: Auth): Promise<void> {
  const response = await rest(
    auth,
    "credit_cards",
    `?id=eq.00000000-0000-0000-0000-000000000000&user_id=eq.${encodeURIComponent(auth.userId)}`,
    {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    },
  );
  if (response.ok)
    throw new Error("credit_cards DELETE não deveria ser permitido ao authenticated.");
}

export async function resetAuthorizedAccount(lockAcquired: boolean): Promise<void> {
  const auth = await authenticate();
  assertIsolationGuards({
    accountPurpose: process.env.E2E_ACCOUNT_PURPOSE || "",
    allowedEmail: process.env.E2E_RESET_ALLOWED_EMAIL || "",
    allowedUserId: process.env.E2E_RESET_ALLOWED_USER_ID || "",
    resetConfirmation: process.env.E2E_ALLOW_FULL_ACCOUNT_RESET || "",
    environment: process.env.E2E_ENVIRONMENT || "",
    workers: process.env.E2E_WORKERS || process.env.PLAYWRIGHT_WORKERS || "",
    lockAcquired,
    sessionEmail: auth.email,
    sessionUserId: auth.userId,
  });
  await assertCardFixturePool(auth);
  await assertNonDeletableOperationalTablesEmpty(auth);
  await assertResetDeleteCapability(auth);
  for (const table of RESET_ORDER) {
    const response = await rest(auth, table, `?user_id=eq.${encodeURIComponent(auth.userId)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
    if (!response.ok) throw new Error(`Reset falhou em ${table} (${response.status}).`);
  }
  await restoreCardFixtures(auth);
}
