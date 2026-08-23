import { expect, test } from "@playwright/test";
import { hasE2ECredentials, loadE2EEnv } from "./env";
import { login } from "./helpers";

loadE2EEnv();
test.skip(
  !hasE2ECredentials(),
  "Defina E2E_TEST_EMAIL e E2E_TEST_PASSWORD para executar E2E autenticado.",
);

test("Perfil mostra Push indisponível sem pedir permissão em contexto inseguro", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: false });
  });
  await login(page);
  await page.goto("/perfil");
  const section = page.getByRole("region", { name: "Notificações neste dispositivo" });
  await expect(section).toContainText("exigem uma conexão segura");
  await expect(section.getByRole("button", { name: "Ativar neste dispositivo" })).toHaveCount(0);
});

test("Perfil mostra permissão bloqueada sem entrar em loop", async ({ page }) => {
  await page.addInitScript(() => {
    let requests = 0;
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: {
        permission: "denied",
        requestPermission: () => {
          requests += 1;
          return Promise.resolve("denied");
        },
      },
    });
    Object.defineProperty(window, "__notificationPermissionRequests", {
      configurable: true,
      get: () => requests,
    });
  });
  await login(page);
  await page.goto("/perfil");
  const section = page.getByRole("region", { name: "Notificações neste dispositivo" });
  await expect(section).toContainText("bloqueadas neste navegador");
  await expect(section.getByRole("button", { name: "Ativar neste dispositivo" })).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as Window & { __notificationPermissionRequests?: number })
          .__notificationPermissionRequests,
    ),
  ).toBe(0);
});
