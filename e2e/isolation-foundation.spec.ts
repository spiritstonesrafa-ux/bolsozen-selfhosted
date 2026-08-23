import { expect, test } from "@playwright/test";
import {
  assertCardDeleteForbidden,
  assertIsolationGuards,
  assertResetDeleteCapability,
  authenticateForIsolation,
  canonicalHash,
  readOwnedCards,
  resetAuthorizedAccount,
  restoreCardFixtures,
  snapshot,
} from "./isolation-foundation";
import { RunOwnership } from "./run-ownership";

test.describe.configure({ mode: "serial" });

test("prepares and proves the canonical non-empty card baseline", async () => {
  const auth = await authenticateForIsolation();
  assertIsolationGuards({
    accountPurpose: process.env.E2E_ACCOUNT_PURPOSE || "",
    allowedEmail: process.env.E2E_RESET_ALLOWED_EMAIL || "",
    allowedUserId: process.env.E2E_RESET_ALLOWED_USER_ID || "",
    resetConfirmation: process.env.E2E_ALLOW_FULL_ACCOUNT_RESET || "",
    environment: process.env.E2E_ENVIRONMENT || "",
    workers: process.env.E2E_WORKERS || "",
    lockAcquired: true,
    sessionEmail: auth.email,
    sessionUserId: auth.userId,
  });
  await expect(assertCardDeleteForbidden(auth)).resolves.toBeUndefined();
  await expect(assertResetDeleteCapability(auth)).resolves.toBeUndefined();
  await resetAuthorizedAccount(true);

  const baseline = await snapshot(auth);
  const baselineHash = canonicalHash(baseline);
  const cards = await readOwnedCards(auth);
  expect(cards.length).toBe(3);
  const run = new RunOwnership();
  const sentinel = await fetch(
    `${process.env.E2E_SUPABASE_URL}/rest/v1/transactions?select=id,user_id,card_id`,
    {
      method: "POST",
      headers: {
        apikey: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
        Authorization: `Bearer ${auth.accessToken}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        user_id: auth.userId,
        kind: "expense",
        amount: 0.01,
        category: "Outros",
        description: `Isolation sentinel ${run.runId}`,
        occurred_at: "2000-01-01",
        card_id: cards[0]!.id,
        payment_method: "credit_card",
      }),
    },
  );
  expect(sentinel.ok).toBeTruthy();
  const created = (await sentinel.json()) as Array<{
    id: string;
    user_id: string;
    card_id: string;
  }>;
  expect(created).toHaveLength(1);
  expect(created[0]!.user_id).toBe(auth.userId);
  expect(created[0]!.card_id).toBe(cards[0]!.id);
  const owned = run.record("transactions", created[0]!.id, auth.userId);
  const deleted = await fetch(
    `${process.env.E2E_SUPABASE_URL}/rest/v1/transactions?id=eq.${encodeURIComponent(owned.id)}&user_id=eq.${encodeURIComponent(auth.userId)}`,
    {
      method: "DELETE",
      headers: {
        apikey: process.env.E2E_SUPABASE_PUBLISHABLE_KEY!,
        Authorization: `Bearer ${auth.accessToken}`,
        Prefer: "return=minimal",
      },
    },
  );
  expect(deleted.ok).toBeTruthy();
  run.markRemoved(owned.runId, owned.table, owned.id, owned.userId);
  await restoreCardFixtures(auth);
  const after = await snapshot(auth);
  expect(canonicalHash(after)).toBe(baselineHash);
  expect(run.pending()).toHaveLength(0);
});
