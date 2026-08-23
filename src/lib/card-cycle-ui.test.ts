import { describe, expect, it } from "vitest";
import { cardCycleInputState, parseCardCycleDay } from "./card-cycle-ui";

describe("card cycle UI values", () => {
  it.each([
    ["", null],
    ["  ", null],
    ["1", 1],
    ["31", 31],
  ])("parses %j as %j", (input, expected) => {
    expect(parseCardCycleDay(input)).toBe(expected);
  });

  it.each(["0", "32", "-1", "1.5", "NaN", "texto"])("rejects %j", (input) => {
    expect(() => parseCardCycleDay(input)).toThrow();
  });

  it.each([
    [null, null, "NO_CONFIG"],
    [null, 28, "PARTIAL_CONFIG"],
    [20, null, "PARTIAL_CONFIG"],
    [20, 28, "COMPLETE_CONFIG"],
  ] as const)("classifies %j/%j", (closingDay, dueDay, expected) => {
    expect(cardCycleInputState(closingDay, dueDay)).toBe(expected);
  });
});
