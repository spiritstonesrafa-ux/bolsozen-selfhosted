import { describe, expect, it } from "vitest";
import { parseBrlAmount, validateSpecificPayment } from "@/lib/card-payment-ui";

describe("card payment modal validation", () => {
  it.each([
    ["250", 250],
    ["250,00", 250],
    ["R$ 1.250,50", 1250.5],
    ["1250.50", 1250.5],
  ])("parses BRL input %s", (input, expected) => {
    expect(parseBrlAmount(input)).toBe(expected);
  });

  it("accepts a specific amount within remaining", () => {
    expect(validateSpecificPayment("250,00", 600)).toEqual({ valid: true, amount: 250 });
  });

  it.each(["", "0", "-10"])("blocks invalid amount %s", (input) => {
    expect(validateSpecificPayment(input, 600).valid).toBe(false);
  });

  it("blocks an amount above remaining", () => {
    expect(validateSpecificPayment("700", 600)).toMatchObject({ valid: false });
  });
});
