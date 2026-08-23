import { describe, expect, it } from "vitest";
import {
  FULL_RESET_CONFIRMATION,
  deltaIds,
  resolveE2ECleanupPolicy,
} from "@/lib/e2e-cleanup-policy";

describe("E2E cleanup policy", () => {
  it("HARN-OWN-01 does not reset when cleanup is inherited without explicit opt-in", () => {
    expect(resolveE2ECleanupPolicy({ E2E_CLEANUP: "true" })).toBe("none");
  });

  it("HARN-OWN-02 treats BEFORE/AFTER delta as detection, not ownership", () => {
    expect(deltaIds([], ["preexisting-id"])).toEqual(["preexisting-id"]);
    expect(resolveE2ECleanupPolicy({ E2E_CLEANUP: "true" })).toBe("none");
  });

  it("HARN-OWN-03 allows a full reset only with the explicit confirmation", () => {
    expect(
      resolveE2ECleanupPolicy({
        E2E_CLEANUP: "true",
        E2E_ALLOW_FULL_ACCOUNT_RESET: FULL_RESET_CONFIRMATION,
      }),
    ).toBe("full-account-reset");
  });

  it("HARN-OWN-04 rejects near-miss reset confirmations", () => {
    expect(
      resolveE2ECleanupPolicy({
        E2E_CLEANUP: "true",
        E2E_ALLOW_FULL_ACCOUNT_RESET: "true",
      }),
    ).toBe("none");
  });

  it("HARN-OWN-05 keeps read-only inherited cleanup non-destructive", () => {
    expect(resolveE2ECleanupPolicy({ E2E_CLEANUP: "true" })).toBe("none");
  });
});
