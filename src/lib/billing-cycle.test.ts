import { describe, expect, it } from "vitest";
import {
  buildBillingSnapshot,
  classifyCardCycle,
  resolveBillingCycle,
  resolveValidDay,
} from "@/lib/billing-cycle";

describe("billing cycle domain", () => {
  it.each([
    ["BC01", "2026-08-17", 20, 28, "2026-08-20", "2026-08-28"],
    ["BC02", "2026-08-21", 20, 28, "2026-09-20", "2026-09-28"],
    ["BC03", "2026-08-20", 25, 5, "2026-08-25", "2026-09-05"],
    ["BC04", "2026-08-26", 25, 5, "2026-09-25", "2026-10-05"],
    ["BC05", "2026-08-20", 20, 28, "2026-08-20", "2026-08-28"],
    ["BC06", "2026-02-10", 10, 31, "2026-02-10", "2026-02-28"],
    ["BC07", "2026-04-10", 31, 28, "2026-04-30", "2026-05-28"],
    ["BC08", "2028-02-10", 10, 29, "2028-02-10", "2028-02-29"],
    ["BC09", "2026-12-21", 20, 5, "2027-01-20", "2027-02-05"],
  ])(
    "%s resolves the approved civil-date rule",
    (_id, purchase, closing, due, expectedClosing, expectedDue) => {
      expect(
        resolveBillingCycle({ purchaseDate: purchase, closingDay: closing, dueDay: due }),
      ).toEqual({
        closingDate: expectedClosing,
        dueDate: expectedDue,
      });
    },
  );

  it("resolves February 2027 day 29 to the last valid day", () => {
    expect(resolveValidDay(2027, 2, 29)).toBe(28);
  });

  it("returns null for no or partial configuration", () => {
    expect(classifyCardCycle({ closingDay: null, dueDay: null })).toBe("NO_CONFIG");
    expect(classifyCardCycle({ closingDay: null, dueDay: 28 })).toBe("PARTIAL_CONFIG");
    expect(classifyCardCycle({ closingDay: 20, dueDay: null })).toBe("PARTIAL_CONFIG");
    expect(
      resolveBillingCycle({ purchaseDate: "2026-08-17", closingDay: null, dueDay: 28 }),
    ).toBeNull();
    expect(
      resolveBillingCycle({ purchaseDate: "2026-08-17", closingDay: 20, dueDay: null }),
    ).toBeNull();
  });

  it("builds snapshots only for credit card payments", () => {
    const cardCycle = { closingDay: 20, dueDay: 28 };
    expect(
      buildBillingSnapshot({ occurredAt: "2026-08-17", paymentMethod: "pix", cardCycle }),
    ).toBeNull();
    expect(
      buildBillingSnapshot({ occurredAt: "2026-08-17", paymentMethod: "credit_card", cardCycle }),
    ).toEqual({
      closingDate: "2026-08-20",
      dueDate: "2026-08-28",
    });
  });

  it.each([0, 32, -1, NaN, 1.5])("rejects invalid configured day %s", (day) => {
    expect(() => resolveValidDay(2026, 8, day)).toThrow(RangeError);
    expect(() => classifyCardCycle({ closingDay: day, dueDay: 28 })).toThrow(RangeError);
  });

  it("rejects invalid civil dates", () => {
    expect(() =>
      resolveBillingCycle({ purchaseDate: "2026-02-30", closingDay: 20, dueDay: 28 }),
    ).toThrow(RangeError);
    expect(() =>
      resolveBillingCycle({ purchaseDate: "2026/08/17", closingDay: 20, dueDay: 28 }),
    ).toThrow(RangeError);
  });
});
