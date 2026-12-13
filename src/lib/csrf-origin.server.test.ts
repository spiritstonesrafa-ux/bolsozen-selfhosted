import { describe, expect, it } from "vitest";
import { getCsrfTrustedOrigins, isTrustedCsrfOrigin } from "@/lib/csrf-origin.server";

describe("CSRF trusted origins", () => {
  it("defaults to local dev and Docker localhost origins when unconfigured", () => {
    expect(getCsrfTrustedOrigins(undefined)).toEqual([
      "http://127.0.0.1:3000",
      "http://localhost:3000",
    ]);
    expect(isTrustedCsrfOrigin("http://localhost:3000", "")).toBe(true);
    expect(isTrustedCsrfOrigin("http://127.0.0.1:3000", "")).toBe(true);
  });

  it("uses only configured origins in production without keeping localhost defaults", () => {
    const configured = "https://app.bolsozen.example, https://www.bolsozen.example/";
    expect(getCsrfTrustedOrigins(configured)).toEqual([
      "https://app.bolsozen.example",
      "https://www.bolsozen.example",
    ]);
    expect(isTrustedCsrfOrigin("https://app.bolsozen.example", configured)).toBe(true);
    expect(isTrustedCsrfOrigin("http://127.0.0.1:3000", configured)).toBe(false);
    expect(isTrustedCsrfOrigin("http://localhost:3000", configured)).toBe(false);
  });

  it("ignores malformed or credentialed origin entries", () => {
    expect(
      getCsrfTrustedOrigins(
        "https://user:pass@evil.example, ftp://bad.example, https://good.example/path",
      ),
    ).toEqual(["http://127.0.0.1:3000", "http://localhost:3000"]);
  });
});
