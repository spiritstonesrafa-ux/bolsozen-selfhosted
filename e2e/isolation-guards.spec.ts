import { expect, test } from "@playwright/test";
import {
  assertCardDeleteForbidden,
  assertIsolationGuards,
  assertResetDeleteCapability,
  authenticateForIsolation,
  RESET_CONFIRMATION,
  readOwnedCards,
} from "./isolation-foundation";

test.describe("E2E isolation guards", () => {
  test("rejects unsafe authorization variants without database access", async () => {
    const valid = {
      accountPurpose: "dedicated_test_only",
      allowedEmail: "e2e@example.invalid",
      allowedUserId: "user-id",
      resetConfirmation: RESET_CONFIRMATION,
      environment: "e2e-local",
      workers: "1",
      lockAcquired: true,
      sessionEmail: "e2e@example.invalid",
      sessionUserId: "user-id",
    };
    for (const [key, value] of Object.entries({
      resetConfirmation: "",
      accountPurpose: "production",
      allowedEmail: "other@example.invalid",
      allowedUserId: "other-user",
      environment: "production",
      workers: "2",
    })) {
      expect(() => assertIsolationGuards({ ...valid, [key]: value })).toThrow();
    }
    expect(() => assertIsolationGuards({ ...valid, lockAcquired: false })).toThrow();
  });

  test("fails closed when authenticated delete coverage is incomplete", async () => {
    const auth = await authenticateForIsolation();
    await expect(assertResetDeleteCapability(auth)).resolves.toBeUndefined();
    await expect(assertCardDeleteForbidden(auth)).resolves.toBeUndefined();
    const cards = await readOwnedCards(auth);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((card) => card.user_id === auth.userId)).toBeTruthy();
  });
});
