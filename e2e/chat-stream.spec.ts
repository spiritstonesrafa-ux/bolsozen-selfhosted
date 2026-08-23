import { expect, test } from "@playwright/test";
import { hasE2ECredentials } from "./env";
import { login, sendChatMessage } from "./helpers";

test.skip(
  !hasE2ECredentials(),
  "Defina E2E_TEST_EMAIL e E2E_TEST_PASSWORD em .env.e2e.local para executar E2E autenticado.",
);

test("Chat encerra streams determinísticos em mensagens consecutivas", async ({ page }) => {
  await login(page);

  const first = await sendChatMessage(page, "Gastei 30 reais ontem no mercado");
  expect(first).toMatch(/R\$\s?30,00/i);

  const second = await sendChatMessage(page, "Quanto gastei este mês?");
  expect(second).not.toEqual("");

  const disabledAi = await sendChatMessage(page, "Vale a pena comprar um celular em 10x?");
  expect(disabledAi).toMatch(/análise por IA está desativada/i);
});
