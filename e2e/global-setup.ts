import type { FullConfig } from "@playwright/test";
import { resolveE2ECleanupPolicy } from "@/lib/e2e-cleanup-policy";
import { loadE2EEnv } from "./env";
import { createBaselineSentinel } from "./baseline-sentinel";
import { acquireSharedAccountLock, releaseSharedAccountLock } from "./shared-account-lock";
import { resetAuthorizedAccount } from "./isolation-foundation";

export default async function globalSetup(_config: FullConfig): Promise<void> {
  await acquireSharedAccountLock();
  try {
    await setupSharedAccount();
  } catch (error) {
    await releaseSharedAccountLock();
    throw error;
  }
}

async function setupSharedAccount(): Promise<void> {
  loadE2EEnv();

  const cleanupPolicy = resolveE2ECleanupPolicy(process.env);
  if (cleanupPolicy === "none" && process.env.E2E_BASELINE_SENTINEL !== "true") return;

  if (cleanupPolicy !== "full-account-reset") {
    await createBaselineSentinel();
    return;
  }
  await resetAuthorizedAccount(true);
  await createBaselineSentinel();
}
