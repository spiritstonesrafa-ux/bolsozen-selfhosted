import type { FullConfig } from "@playwright/test";
import { verifyAndRemoveBaselineSentinel } from "./baseline-sentinel";
import { releaseSharedAccountLock } from "./shared-account-lock";

export default async function globalTeardown(_config: FullConfig): Promise<void> {
  try {
    await verifyAndRemoveBaselineSentinel();
  } finally {
    await releaseSharedAccountLock();
  }
}
