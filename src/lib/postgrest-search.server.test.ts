import { describe, expect, it } from "vitest";
import { sanitizePostgrestSearchTerm } from "@/lib/postgrest-search.server";

describe("sanitizePostgrestSearchTerm", () => {
  it("preserves normal search terms with accents", () => {
    expect(sanitizePostgrestSearchTerm("  Café São Paulo  ")).toBe("Café São Paulo");
  });

  it("strips PostgREST filter delimiters and wildcards", () => {
    expect(sanitizePostgrestSearchTerm('foo,id.eq.1,(bar)%_*"\\')).toBe("foo id.eq.1 bar");
  });

  it("bounds excessively long search strings", () => {
    expect(sanitizePostgrestSearchTerm("a".repeat(250))).toHaveLength(100);
  });
});
