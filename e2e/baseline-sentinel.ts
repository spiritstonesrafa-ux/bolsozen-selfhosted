type Auth = { accessToken: string; userId: string };

let sentinelId: string | null = null;

function config() {
  return {
    url: process.env.E2E_SUPABASE_URL || process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL,
    key:
      process.env.E2E_SUPABASE_PUBLISHABLE_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY,
    email: process.env.E2E_TEST_EMAIL,
    password: process.env.E2E_TEST_PASSWORD,
  };
}

async function authenticate(): Promise<Auth> {
  const { url, key, email, password } = config();
  if (!url || !key || !email || !password) throw new Error("Credenciais E2E ausentes.");
  const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`Falha de autenticação do sentinel (${response.status}).`);
  const data = (await response.json()) as { access_token?: string; user?: { id?: string } };
  if (!data.access_token || !data.user?.id) throw new Error("Sessão inválida para o sentinel.");
  return { accessToken: data.access_token, userId: data.user.id };
}

async function rest(path: string, auth: Auth, init: RequestInit = {}): Promise<Response> {
  const { url, key } = config();
  if (!url || !key) throw new Error("Configuração Supabase E2E ausente.");
  return fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${auth.accessToken}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

export async function createBaselineSentinel(): Promise<void> {
  if (process.env.E2E_BASELINE_SENTINEL !== "true") return;
  const auth = await authenticate();
  const response = await rest("transactions?select=id", auth, {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      user_id: auth.userId,
      kind: "expense",
      amount: 0.01,
      category: "Outros",
      description: "Harness baseline sentinel",
      occurred_at: "2000-01-01",
    }),
  });
  if (!response.ok) throw new Error(`Falha ao criar sentinel (${response.status}).`);
  const rows = (await response.json()) as Array<{ id: string }>;
  if (rows.length !== 1) throw new Error(`Sentinel create count inesperado: ${rows.length}.`);
  sentinelId = rows[0]!.id;
  console.log("E2E_BASELINE_SENTINEL_CREATED=YES");
}

export async function verifyAndRemoveBaselineSentinel(): Promise<void> {
  if (!sentinelId) return;
  const id = sentinelId;
  sentinelId = null;
  const auth = await authenticate();
  const query = await rest(
    `transactions?select=id&id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
    auth,
  );
  if (!query.ok) throw new Error(`Falha ao verificar sentinel (${query.status}).`);
  const rows = (await query.json()) as Array<{ id: string }>;
  const survived = rows.length === 1;
  if (survived) {
    const cleanup = await rest(
      `transactions?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
      auth,
      {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      },
    );
    if (!cleanup.ok) throw new Error(`Falha ao remover sentinel (${cleanup.status}).`);
  }
  console.log(`E2E_BASELINE_SENTINEL_SURVIVED=${survived ? "YES" : "NO"}`);
  if (!survived) throw new Error("Baseline sentinel foi removido durante a suíte.");
}
