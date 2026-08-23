const DEFAULT_LOCAL_ORIGIN = "http://127.0.0.1:3000";

function canonicalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function getCsrfTrustedOrigins(
  configured = process.env.CSRF_TRUSTED_ORIGINS,
): string[] {
  const values = configured?.split(",") ?? [];
  const origins = values
    .map(canonicalizeOrigin)
    .filter((origin): origin is string => origin !== null);

  if (!origins.includes(DEFAULT_LOCAL_ORIGIN)) origins.push(DEFAULT_LOCAL_ORIGIN);
  return [...new Set(origins)];
}

export function isTrustedCsrfOrigin(
  origin: string,
  configured = process.env.CSRF_TRUSTED_ORIGINS,
): boolean {
  return getCsrfTrustedOrigins(configured).includes(origin);
}
