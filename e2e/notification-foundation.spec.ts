import { expect, test } from "@playwright/test";

test("manifest e service worker da fundação PWA são acessíveis", async ({ page, request }) => {
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBeTruthy();
  expect(manifest.headers()["content-type"]).toContain("application/manifest+json");
  const manifestBody = await manifest.json();
  expect(manifestBody.display).toBe("standalone");
  expect(manifestBody.icons).toHaveLength(2);

  const serviceWorker = await request.get("/sw.js");
  expect(serviceWorker.ok()).toBeTruthy();
  expect(serviceWorker.headers()["content-type"]).toContain("javascript");

  await page.goto("/");
  await expect(page).toHaveTitle(/BolsoZen/);
});
