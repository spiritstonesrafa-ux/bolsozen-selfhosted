export type CspEnvironment = "development" | "production";

type CspOptions = {
  environment: CspEnvironment;
  nonce: string;
  supabaseUrl: string;
};

const NONCE_PATTERN = /^[A-Fa-f0-9]{32}$/u;

function parseDirectives(policy: string): Map<string, string[]> {
  const parsed = new Map<string, string[]>();
  for (const rawDirective of policy.split(";")) {
    const directive = rawDirective.trim();
    if (!directive) continue;
    const [name, ...values] = directive.split(/\s+/u);
    if (!name || values.length === 0 || parsed.has(name)) {
      throw new Error("CSP contains an empty or duplicate directive.");
    }
    parsed.set(name, values);
  }
  if (parsed.size === 0) throw new Error("CSP must not be empty.");
  return parsed;
}

function requireExact(directives: Map<string, string[]>, name: string, expected: string[]): void {
  const actual = directives.get(name);
  if (
    !actual ||
    actual.length !== expected.length ||
    actual.some((value, i) => value !== expected[i])
  ) {
    throw new Error(`CSP directive ${name} is missing or permissive.`);
  }
}

export function validateProductionContentSecurityPolicy(policy: string): void {
  const directives = parseDirectives(policy);
  requireExact(directives, "default-src", ["'self'"]);
  requireExact(directives, "base-uri", ["'self'"]);
  requireExact(directives, "object-src", ["'none'"]);
  requireExact(directives, "frame-ancestors", ["'none'"]);
  requireExact(directives, "script-src-attr", ["'none'"]);

  const allSources = Array.from(directives.values()).flat();
  if (allSources.includes("*")) throw new Error("CSP wildcard is forbidden.");

  const scriptSources = directives.get("script-src") ?? [];
  const nonceSources = scriptSources.filter((source) => /^'nonce-[A-Fa-f0-9]{32}'$/u.test(source));
  if (
    scriptSources.length !== 2 ||
    scriptSources[0] !== "'self'" ||
    nonceSources.length !== 1 ||
    scriptSources.some((source) =>
      ["'unsafe-inline'", "'unsafe-eval'", "data:", "blob:", "*"].includes(source),
    )
  ) {
    throw new Error("Production script-src must contain only self and one response nonce.");
  }

  const connectSources = directives.get("connect-src") ?? [];
  if (
    connectSources.length < 3 ||
    connectSources[0] !== "'self'" ||
    connectSources.some(
      (source) =>
        source === "*" ||
        source === "https:" ||
        source === "wss:" ||
        source.startsWith("http:") ||
        source.includes("*"),
    )
  ) {
    throw new Error("Production connect-src must use explicit secure origins.");
  }
}

function assertNonce(nonce: string): void {
  if (!NONCE_PATTERN.test(nonce) || /^([A-Fa-f0-9])\1{31}$/u.test(nonce)) {
    throw new Error("CSP nonce must be a non-trivial 128-bit hexadecimal value.");
  }
}

function supabaseConnectSources(urlValue: string, environment: CspEnvironment): string[] {
  const url = new URL(urlValue);
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Supabase CSP origin must not contain credentials, path, query or fragment.");
  }
  if (url.protocol !== "https:" && !(environment === "development" && isLocal)) {
    throw new Error("Supabase CSP origin must use HTTPS outside local development.");
  }

  const websocketProtocol = url.protocol === "https:" ? "wss:" : "ws:";
  return [url.origin, `${websocketProtocol}//${url.host}`];
}

export function createCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function buildContentSecurityPolicy({
  environment,
  nonce,
  supabaseUrl,
}: CspOptions): string {
  assertNonce(nonce);
  const connectSources = ["'self'", ...supabaseConnectSources(supabaseUrl, environment)];

  if (environment === "development") {
    connectSources.push("ws://localhost:3000", "ws://127.0.0.1:3000");
  }

  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "base-uri": ["'self'"],
    "object-src": ["'none'"],
    "frame-ancestors": ["'none'"],
    "form-action": ["'self'"],
    "script-src": ["'self'", `'nonce-${nonce}'`],
    "script-src-attr": ["'none'"],
    "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    "img-src": ["'self'", "blob:"],
    "font-src": ["'self'", "https://fonts.gstatic.com"],
    "connect-src": Array.from(new Set(connectSources)),
    "worker-src": ["'self'"],
    "manifest-src": ["'self'"],
    "media-src": ["'self'", "blob:"],
    "frame-src": ["'none'"],
  };

  const policy = Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
  if (environment === "production") validateProductionContentSecurityPolicy(policy);
  return policy;
}
