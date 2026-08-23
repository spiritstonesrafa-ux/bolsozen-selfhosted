import { expect, test } from "@playwright/test";
import { hasE2ECredentials, loadE2EEnv } from "./env";
import { deleteOwnedE2ERows, login } from "./helpers";

loadE2EEnv();
test.describe.configure({ mode: "serial" });
test.skip(
  !hasE2ECredentials(),
  "Defina E2E_TEST_EMAIL e E2E_TEST_PASSWORD para executar E2E autenticado.",
);

type Preference = {
  id: string;
  daily_reminder_enabled: boolean;
  daily_reminder_time: string | null;
  timezone: string | null;
};

let baseline: Preference[] = [];

async function preferences(init: RequestInit = {}, id?: string): Promise<Preference[]> {
  const url = process.env.E2E_SUPABASE_URL!;
  const key = process.env.E2E_SUPABASE_PUBLISHABLE_KEY!;
  const authResponse = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: process.env.E2E_TEST_EMAIL,
      password: process.env.E2E_TEST_PASSWORD,
    }),
  });
  if (!authResponse.ok) throw new Error(`E2E auth failed: ${authResponse.status}`);
  const auth = (await authResponse.json()) as { access_token: string };
  const response = await fetch(
    `${url}/rest/v1/notification_preferences?select=id,daily_reminder_enabled,daily_reminder_time,timezone${id ? `&id=eq.${encodeURIComponent(id)}` : ""}`,
    {
      ...init,
      headers: {
        apikey: key,
        Authorization: `Bearer ${auth.access_token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    },
  );
  if (!response.ok) throw new Error(`Preference REST failed: ${response.status}`);
  return response.status === 204 ? [] : ((await response.json()) as Preference[]);
}

test.beforeEach(async () => {
  baseline = await preferences();
});

test.afterEach(async () => {
  const current = await preferences();
  const baselineIds = new Set(baseline.map((row) => row.id));
  await deleteOwnedE2ERows({
    notification_preferences: current
      .filter((row) => !baselineIds.has(row.id))
      .map((row) => row.id),
  });
  for (const row of baseline) {
    await preferences(
      {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          daily_reminder_enabled: row.daily_reminder_enabled,
          daily_reminder_time: row.daily_reminder_time,
          timezone: row.timezone,
        }),
      },
      row.id,
    );
  }
});

test("Perfil salva, recarrega e desativa o lembrete diario", async ({ page }) => {
  await login(page);
  await page.goto("/perfil");

  const section = page.getByRole("region", { name: /Lembrete/ });
  const toggle = section.getByRole("switch", { name: /Ativar lembrete/ });
  const time = section.locator('input[type="time"]');
  const save = section.getByRole("button", { name: "Salvar lembrete" });

  await expect(toggle).toBeVisible();
  await expect(time).toHaveValue("20:00");
  await toggle.check();
  await time.fill("20:30");
  await save.click();
  await expect(section).toContainText(/Lembrete (diario )?configurado\./i);

  await page.reload();
  const reloaded = page.getByRole("region", { name: /Lembrete/ });
  await expect(reloaded.getByRole("switch", { name: /Ativar lembrete/ })).toBeChecked();
  await expect(reloaded.locator('input[type="time"]')).toHaveValue("20:30");

  await reloaded.getByRole("switch", { name: /Ativar lembrete/ }).uncheck();
  await reloaded.getByRole("button", { name: "Salvar lembrete" }).click();
  await expect(reloaded).toContainText("Lembrete diario configurado.");

  await page.reload();
  const disabled = page.getByRole("region", { name: /Lembrete/ });
  await expect(disabled.getByRole("switch", { name: /Ativar lembrete/ })).not.toBeChecked();
  await expect(disabled.locator('input[type="time"]')).toHaveValue("20:30");
});
