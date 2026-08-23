import { describe, expect, it } from "vitest";
import { cardCyclePatchSchema, creditCardNameSchema } from "@/lib/credit-cards.server";

describe("credit card domain", () => {
  it("trims names and enforces the 1–60 character boundary", () => {
    expect(creditCardNameSchema.parse("  Nubank  ")).toBe("Nubank");
    expect(() => creditCardNameSchema.parse("   ")).toThrow();
    expect(() => creditCardNameSchema.parse("a".repeat(61))).toThrow();
  });

  it("validates optional cycle days server-side", () => {
    expect(cardCyclePatchSchema.parse({ closingDay: 1, dueDay: 31 })).toEqual({
      closingDay: 1,
      dueDay: 31,
    });
    expect(cardCyclePatchSchema.parse({ closingDay: null, dueDay: null })).toEqual({
      closingDay: null,
      dueDay: null,
    });
    for (const value of [0, 32, 1.5, Number.NaN, "28"]) {
      expect(() => cardCyclePatchSchema.parse({ dueDay: value })).toThrow();
    }
  });
});
