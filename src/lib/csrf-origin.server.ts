const DEFAULT_LOCAL_ORIGINS = ["http://127.0.0.1:3000", "http://localhost:3000"] as const;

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

function normalizeVercelOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return canonicalizeOrigin(candidate);
}

export function getCsrfTrustedOrigins(
  configured?: string,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const rawConfigured = configured !== undefined ? configured : env["CSRF_TRUSTED_ORIGINS"];
  const values = rawConfigured?.split(",") ?? [];
  const origins = [
    ...new Set(
      values.map(canonicalizeOrigin).filter((origin): origin is string => origin !== null),
    ),
  ];

  if (origins.length > 0) return origins;

  if (env["VERCEL"] === "1") {
    const vercelOrigins = [
      ...new Set(
        [env["VERCEL_PROJECT_PRODUCTION_URL"], env["VERCEL_URL"]]
          .map(normalizeVercelOrigin)
          .filter((origin): origin is string => origin !== null),
      ),
    ];
    if (vercelOrigins.length > 0) return vercelOrigins;
  }

  return [...DEFAULT_LOCAL_ORIGINS];
}

export function isTrustedCsrfOrigin(
  origin: string,
  configured?: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return getCsrfTrustedOrigins(configured, env).includes(origin);
}
