import { describe, expect, it } from "vitest";
import { parseNaturalDate } from "./date-intent-parser.server";
import { civilDateAsDate } from "./local-date";

describe("natural date parsing", () => {
  const base = new Date("2026-08-19T12:00:00.000Z");

  it.each([
    ["ontem", "2026-08-18"],
    ["hoje", "2026-08-19"],
    ["amanhã", "2026-08-20"],
  ])("resolves %s from the Sao Paulo civil date", (text, expected) => {
    expect(parseNaturalDate(text, base)).toMatchObject({ kind: "point", date: expected });
  });

  it("uses Sao Paulo date at a UTC boundary", () => {
    const beforeLocalMidnight = new Date("2026-08-19T02:30:00.000Z");
    expect(parseNaturalDate("ontem", civilDateAsDate(beforeLocalMidnight))).toMatchObject({
      kind: "point",
      date: "2026-08-17",
    });
  });
});
