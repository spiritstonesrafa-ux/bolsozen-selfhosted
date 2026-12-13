import { describe, expect, it } from "vitest";
import {
  buildContentSecurityPolicy,
  createCspNonce,
  validateProductionContentSecurityPolicy,
} from "./content-security-policy";

const NONCE = "0123456789abcdef0123456789abcdef";
const SUPABASE_URL = "https://project-ref.supabase.co";
const SYNTHETIC_AUTH_USER = "fixture-user";
const SYNTHETIC_AUTH_PASSWORD = "fixture-password";
const SYNTHETIC_AUTH_HOST = "example.invalid";
const SYNTHETIC_AUTHENTICATED_URL = [
  "https://",
  SYNTHETIC_AUTH_USER,
  ":",
  SYNTHETIC_AUTH_PASSWORD,
  "@",
  SYNTHETIC_AUTH_HOST,
].join("");

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((directive) => {
      const [name, ...values] = directive.trim().split(/\s+/u);
      return [name ?? "", values] as const;
    }),
  );
}

describe("content security policy", () => {
  it("builds a restrictive production policy with an exact Supabase HTTP and WebSocket origin", () => {
    const policy = buildContentSecurityPolicy({
      environment: "production",
      nonce: NONCE,
      supabaseUrl: SUPABASE_URL,
    });
    const parsed = directives(policy);

    expect(parsed.get("default-src")).toEqual(["'self'"]);
    expect(parsed.get("base-uri")).toEqual(["'self'"]);
    expect(parsed.get("object-src")).toEqual(["'none'"]);
    expect(parsed.get("frame-ancestors")).toEqual(["'none'"]);
    expect(parsed.get("form-action")).toEqual(["'self'"]);
    expect(parsed.get("script-src")).toEqual(["'self'", `'nonce-${NONCE}'`]);
    expect(parsed.get("script-src-attr")).toEqual(["'none'"]);
    expect(parsed.get("connect-src")).toEqual([
      "'self'",
      SUPABASE_URL,
      "wss://project-ref.supabase.co",
    ]);
  });

  it("never places unsafe script sources, wildcard, data or blob in script-src", () => {
    const parsed = directives(
      buildContentSecurityPolicy({
        environment: "production",
        nonce: NONCE,
        supabaseUrl: SUPABASE_URL,
      }),
    );
    const scripts = parsed.get("script-src") ?? [];
    expect(scripts).not.toContain("*");
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(scripts).not.toContain("data:");
    expect(scripts).not.toContain("blob:");
  });

  it.each(["", "short", "00000000000000000000000000000000", "not-a-valid-nonce-value-00000000"])(
    "rejects an empty, malformed or trivial nonce: %s",
    (nonce) => {
      expect(() =>
        buildContentSecurityPolicy({
          environment: "production",
          nonce,
          supabaseUrl: SUPABASE_URL,
        }),
      ).toThrow(/nonce/u);
    },
  );

  it.each([
    "http://project-ref.supabase.co",
    SYNTHETIC_AUTHENTICATED_URL,
    "https://project-ref.supabase.co/rest/v1",
    `https://${SYNTHETIC_AUTH_HOST}?token=synthetic-token`,
  ])("rejects an unsafe or over-specific production connection origin: %s", (supabaseUrl) => {
    expect(() =>
      buildContentSecurityPolicy({ environment: "production", nonce: NONCE, supabaseUrl }),
    ).toThrow();
  });

  it("keeps local HMR WebSockets confined to development", () => {
    const development = buildContentSecurityPolicy({
      environment: "development",
      nonce: NONCE,
      supabaseUrl: "http://127.0.0.1:54321",
    });
    const production = buildContentSecurityPolicy({
      environment: "production",
      nonce: NONCE,
      supabaseUrl: SUPABASE_URL,
    });
    expect(directives(development).get("connect-src")).toContain("ws://127.0.0.1:3000");
    expect(directives(production).get("connect-src")).not.toContain("ws://127.0.0.1:3000");
  });

  it.each([
    ["empty policy", ""],
    [
      "wildcard",
      `default-src *; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-${NONCE}'; script-src-attr 'none'; connect-src 'self' ${SUPABASE_URL} wss://project-ref.supabase.co`,
    ],
    [
      "unsafe inline script",
      `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'unsafe-inline'; script-src-attr 'none'; connect-src 'self' ${SUPABASE_URL} wss://project-ref.supabase.co`,
    ],
    [
      "unsafe eval",
      `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-${NONCE}' 'unsafe-eval'; script-src-attr 'none'; connect-src 'self' ${SUPABASE_URL} wss://project-ref.supabase.co`,
    ],
    [
      "permissive objects",
      `default-src 'self'; base-uri 'self'; object-src 'self'; frame-ancestors 'none'; script-src 'self' 'nonce-${NONCE}'; script-src-attr 'none'; connect-src 'self' ${SUPABASE_URL} wss://project-ref.supabase.co`,
    ],
    [
      "missing frame ancestors",
      `default-src 'self'; base-uri 'self'; object-src 'none'; script-src 'self' 'nonce-${NONCE}'; script-src-attr 'none'; connect-src 'self' ${SUPABASE_URL} wss://project-ref.supabase.co`,
    ],
    [
      "permissive script attributes",
      `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-${NONCE}'; script-src-attr 'unsafe-inline'; connect-src 'self' ${SUPABASE_URL} wss://project-ref.supabase.co`,
    ],
    [
      "broad connections",
      `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-${NONCE}'; script-src-attr 'none'; connect-src 'self' https: wss:`,
    ],
    [
      "duplicate directive",
      `default-src 'self'; default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nonce-${NONCE}'; script-src-attr 'none'; connect-src 'self' ${SUPABASE_URL} wss://project-ref.supabase.co`,
    ],
  ])("rejects an unsafe production policy: %s", (_name, policy) => {
    expect(() => validateProductionContentSecurityPolicy(policy)).toThrow();
  });

  it("generates independent 128-bit hexadecimal nonces", () => {
    const values = Array.from({ length: 100 }, () => createCspNonce());
    expect(values.every((nonce) => /^[a-f0-9]{32}$/u.test(nonce))).toBe(true);
    expect(new Set(values).size).toBe(values.length);
  });
});
