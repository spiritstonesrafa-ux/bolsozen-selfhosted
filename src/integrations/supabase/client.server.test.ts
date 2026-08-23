import { afterEach, describe, expect, it, vi } from "vitest";
import { createSupabaseFetch, resolveSupabaseAdminKey } from "./client.server";

afterEach(() => vi.restoreAllMocks());

describe("server Supabase admin key resolution", () => {
  it("prefers a modern secret key", () => {
    expect(
      resolveSupabaseAdminKey({
        SUPABASE_SECRET_KEY: "sb_secret_fake-modern",
        SUPABASE_SERVICE_ROLE_KEY: "legacy-fake",
      }),
    ).toEqual({ key: "sb_secret_fake-modern", source: "SUPABASE_SECRET_KEY" });
  });

  it("falls back to the legacy service role key", () => {
    expect(resolveSupabaseAdminKey({ SUPABASE_SERVICE_ROLE_KEY: "legacy-fake" })).toEqual({
      key: "legacy-fake",
      source: "SUPABASE_SERVICE_ROLE_KEY",
    });
  });

  it("does not treat a publishable key as an admin key", () => {
    expect(() =>
      resolveSupabaseAdminKey({ SUPABASE_PUBLISHABLE_KEY: "sb_publishable_fake" }),
    ).toThrow(/SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("fails closed without an admin key and never includes values in the error", () => {
    const modern = "sb_secret_fake-modern";
    const legacy = "legacy-fake";
    let thrown: unknown;
    try {
      resolveSupabaseAdminKey({});
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toContain(modern);
    expect((thrown as Error).message).not.toContain(legacy);
  });

  it("removes bearer auth for an opaque sb_secret key and keeps apikey", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
    const wrapped = createSupabaseFetch("sb_secret_fake-modern");
    await wrapped("https://example.test", {
      headers: { Authorization: "Bearer sb_secret_fake-modern" },
    });
    const headers = fetchMock.mock.calls[0]?.[1]?.headers;
    const normalized = new Headers(headers);
    expect(normalized.get("authorization")).toBeNull();
    expect(normalized.get("apikey")).toBe("sb_secret_fake-modern");
  });
});
