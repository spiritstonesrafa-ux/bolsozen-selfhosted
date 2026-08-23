import { expect, test, type APIRequestContext } from "@playwright/test";
import { deleteOwnedE2ERows, login, readE2ERows, sendChatMessage } from "./helpers";
import { RunOwnership } from "./run-ownership";

type ScriptTag = {
  attributes: string;
  body: string;
  nonce: string | null;
  src: string | null;
};

function parseDirectives(header: string): Map<string, string[]> {
  return new Map(
    header
      .split(";")
      .map((directive) => directive.trim())
      .filter(Boolean)
      .map((directive) => {
        const [name, ...values] = directive.split(/\s+/u);
        return [name, values] as const;
      }),
  );
}

function nonceFromPolicy(header: string): string {
  const scriptSources = parseDirectives(header).get("script-src") ?? [];
  const nonceSources = scriptSources.filter((source) => /^'nonce-[A-Fa-f0-9]{32}'$/u.test(source));
  expect(nonceSources).toHaveLength(1);
  return nonceSources[0].slice("'nonce-".length, -1);
}

function attributeValue(attributes: string, name: string): string | null {
  const match = attributes.match(new RegExp(`(?:^|\\s)${name}=["']([^"']+)["']`, "iu"));
  return match?.[1] ?? null;
}

function scriptTags(html: string): ScriptTag[] {
  return Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu), (match) => ({
    attributes: match[1],
    body: match[2],
    nonce: attributeValue(match[1], "nonce"),
    src: attributeValue(match[1], "src"),
  }));
}

async function fetchDocument(request: APIRequestContext) {
  const response = await request.get("/", { failOnStatusCode: true });
  const csp = response.headers()["content-security-policy"];
  const html = await response.text();
  return { csp, html, scripts: scriptTags(html) };
}

test("production HTML enforces a nonce-based CSP on every inline SSR script", async ({
  request,
}) => {
  const document = await fetchDocument(request);
  expect(document.csp).toBeTruthy();

  const directives = parseDirectives(document.csp!);
  const scriptSources = directives.get("script-src") ?? [];
  expect(directives.get("default-src")).toEqual(["'self'"]);
  expect(directives.get("base-uri")).toEqual(["'self'"]);
  expect(directives.get("object-src")).toEqual(["'none'"]);
  expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
  expect(directives.get("script-src-attr")).toEqual(["'none'"]);
  expect(scriptSources).not.toContain("*");
  expect(scriptSources).not.toContain("'unsafe-inline'");
  expect(scriptSources).not.toContain("'unsafe-eval'");

  const nonce = nonceFromPolicy(document.csp!);
  const inlineScripts = document.scripts.filter((script) => script.src === null);
  expect(inlineScripts.length).toBeGreaterThanOrEqual(3);
  expect(inlineScripts.every((script) => script.nonce === nonce)).toBe(true);
  expect(inlineScripts.some((script) => script.body.includes("$_TSR"))).toBe(true);
});

test("ten sequential SSR documents rotate the nonce without mismatches", async ({ request }) => {
  const nonces = new Set<string>();
  for (let index = 0; index < 10; index += 1) {
    const document = await fetchDocument(request);
    const nonce = nonceFromPolicy(document.csp!);
    expect(
      document.scripts
        .filter((script) => script.src === null)
        .every((script) => script.nonce === nonce),
    ).toBe(true);
    nonces.add(nonce);
  }
  expect(nonces.size).toBe(10);
});

test("twenty concurrent SSR documents keep nonce state response-scoped", async ({ request }) => {
  const documents = await Promise.all(Array.from({ length: 20 }, () => fetchDocument(request)));
  const nonces = documents.map((document) => nonceFromPolicy(document.csp!));

  expect(new Set(nonces).size).toBe(20);
  for (const [index, document] of documents.entries()) {
    expect(
      document.scripts
        .filter((script) => script.src === null)
        .every((script) => script.nonce === nonces[index]),
    ).toBe(true);
  }
});

test("enforced CSP preserves hydration, authenticated UI, Zen streaming and PWA", async ({
  page,
}) => {
  const run = new RunOwnership();
  const beforeMessages = await readE2ERows<{ id: string; user_id: string }>(
    "chat_messages",
    "id,user_id",
  );
  const beforeIds = new Set(beforeMessages.map((message) => message.id));
  const cspViolations: string[] = [];
  const pageErrors: string[] = [];
  const cspRequestFailures: string[] = [];

  page.on("console", (message) => {
    if (/content security policy|refused to/iu.test(message.text())) {
      cspViolations.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    if (/blocked|csp/iu.test(reason))
      cspRequestFailures.push(`${request.resourceType()}:${reason}`);
  });

  try {
    await page.goto("/");
    await expect(page).toHaveTitle(/BolsoZen/u);
    await login(page);
    await expect(
      page.getByRole("heading", { name: "Saldo disponível", exact: true }),
    ).toBeVisible();

    const answer = await sendChatMessage(page, "Quanto gastei hoje?");
    expect(answer).not.toEqual("");

    await expect
      .poll(async () =>
        page.evaluate(async () => {
          if (!("serviceWorker" in navigator)) return false;
          return Boolean(await navigator.serviceWorker.getRegistration());
        }),
      )
      .toBe(true);

    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(cspRequestFailures).toEqual([]);
  } finally {
    const afterMessages = await readE2ERows<{ id: string; user_id: string }>(
      "chat_messages",
      "id,user_id",
    );
    const created = afterMessages.filter((message) => !beforeIds.has(message.id));
    for (const message of created) run.record("chat_messages", message.id, message.user_id);
    await deleteOwnedE2ERows({ chat_messages: created.map((message) => message.id) });
    for (const resource of run.pending()) {
      run.markRemoved(resource.runId, resource.table, resource.id, resource.userId);
    }
    expect(run.pending()).toHaveLength(0);
  }
});
