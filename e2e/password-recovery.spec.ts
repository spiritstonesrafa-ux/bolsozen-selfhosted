import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test.describe("password recovery UI", () => {
  test("shows forgot mode only from sign-in without submitting a real email", async ({ page }) => {
    await page.goto("/auth");
    await expect(page.getByRole("button", { name: "Esqueci minha senha?" })).toHaveCount(0);
    await page.getByRole("button", { name: "Já tenho uma conta" }).click();
    await expect(page.getByRole("button", { name: "Esqueci minha senha?" })).toBeVisible();

    await page.getByRole("button", { name: "Esqueci minha senha?" }).click();
    await expect(page.getByRole("heading", { name: "Recuperar senha" })).toBeVisible();
    await expect(page.getByLabel("Senha")).toHaveCount(0);
    await expect(page.getByLabel("E-mail")).toBeVisible();
    await expect(page.getByRole("button", { name: "Enviar link de recuperação" })).toBeVisible();
  });

  test("returns to login and keeps reset unavailable without recovery session", async ({
    page,
  }) => {
    await page.goto("/reset-password");
    await expect(page.getByRole("heading", { name: "Criar nova senha" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Salvar nova senha" })).toBeDisabled();
    await page.getByRole("button", { name: "Voltar para o login" }).click();
    await expect(page).toHaveURL(/\/auth\?mode=signin$/);
    await expect(page.getByRole("button", { name: "Esqueci minha senha?" })).toBeVisible();
  });

  test("routes a recovery callback to the new-password screen", async ({ page }) => {
    await page.goto("/auth#type=recovery");
    await expect(page).toHaveURL(/\/reset-password$/);
    await expect(page.getByRole("heading", { name: "Criar nova senha" })).toBeVisible();
  });

  test("keeps normal login, authenticated routes, and logout working", async ({ page }) => {
    await login(page);
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto("/chat");
    await expect(page.getByLabel("Mensagem para o Zen")).toBeVisible();

    await page.goto("/historico");
    await expect(page.getByLabel("Buscar no histórico")).toBeVisible();

    await page.goto("/perfil");
    await page.getByRole("button", { name: "Sair da conta" }).click();
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth(?:\?mode=signin)?$/);
  });
});
