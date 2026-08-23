export const FULL_RESET_CONFIRMATION = "I_UNDERSTAND_FULL_E2E_RESET";

export type E2ECleanupPolicy = "none" | "full-account-reset";

export function resolveE2ECleanupPolicy(env: {
  E2E_CLEANUP?: string;
  E2E_ALLOW_FULL_ACCOUNT_RESET?: string;
}): E2ECleanupPolicy {
  if (env.E2E_CLEANUP === "true" && env.E2E_ALLOW_FULL_ACCOUNT_RESET === FULL_RESET_CONFIRMATION) {
    return "full-account-reset";
  }
  return "none";
}

export function deltaIds(before: readonly string[], after: readonly string[]): string[] {
  const beforeIds = new Set(before);
  return after.filter((id) => !beforeIds.has(id));
}
