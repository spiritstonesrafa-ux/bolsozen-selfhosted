export function isPasswordRecoveryHash(hash: string): boolean {
  return new URLSearchParams(hash.replace(/^#/, "")).get("type") === "recovery";
}

export function isPasswordRecoveryCallback(): boolean {
  return typeof window !== "undefined" && isPasswordRecoveryHash(window.location.hash);
}
