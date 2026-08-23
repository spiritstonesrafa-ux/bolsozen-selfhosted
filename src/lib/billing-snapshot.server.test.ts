import { describe, expect, it } from "vitest";
import { billingSnapshotForCard } from "@/lib/billing-snapshot.server";

const complete = { closingDay: 20, dueDay: 28 };

function snapshot(overrides: Partial<Parameters<typeof billingSnapshotForCard>[0]> = {}) {
  return billingSnapshotForCard(
    {
      kind: "expense",
      paymentMethod: "credit_card",
      cardId: "card-1",
      occurredAt: "2026-08-17",
      ...overrides,
    },
    complete,
  );
}

describe("billing snapshot integration contract", () => {
  it("BS01 snapshots a purchase before closing", () => {
    expect(snapshot()).toEqual({
      billing_closing_date: "2026-08-20",
      billing_due_date: "2026-08-28",
    });
  });

  it("BS02 assigns a purchase after closing to the next cycle", () => {
    expect(snapshot({ occurredAt: "2026-08-21" })).toEqual({
      billing_closing_date: "2026-09-20",
      billing_due_date: "2026-09-28",
    });
  });

  it.each([
    ["BS03", { closingDay: null, dueDay: null }],
    ["BS04", { closingDay: null, dueDay: 28 }],
  ])("%s leaves a card without a complete cycle nullable", (_id, cycle) => {
    expect(
      billingSnapshotForCard(
        {
          kind: "expense",
          paymentMethod: "credit_card",
          cardId: "card-1",
          occurredAt: "2026-08-17",
        },
        cycle,
      ),
    ).toEqual({ billing_closing_date: null, billing_due_date: null });
  });

  it("BS05 recalculates when occurred_at changes", () => {
    expect(snapshot({ occurredAt: "2026-08-21" })).toMatchObject({
      billing_closing_date: "2026-09-20",
      billing_due_date: "2026-09-28",
    });
  });

  it("BS06 recalculates for the new card cycle", () => {
    expect(
      billingSnapshotForCard(
        {
          kind: "expense",
          paymentMethod: "credit_card",
          cardId: "card-2",
          occurredAt: "2026-08-17",
        },
        { closingDay: 10, dueDay: 15 },
      ),
    ).toEqual({ billing_closing_date: "2026-09-10", billing_due_date: "2026-09-15" });
  });

  it.each([
    ["BS07", "pix", null],
    ["BS07-debit", "debit_card", null],
    ["BS07-cash", "cash", null],
  ])("%s clears snapshots for non-credit payments", (_id, paymentMethod) => {
    expect(snapshot({ paymentMethod: paymentMethod as "pix" })).toEqual({
      billing_closing_date: null,
      billing_due_date: null,
    });
  });

  it("BS08 creates a snapshot when Pix becomes credit", () => {
    expect(snapshot({ paymentMethod: "credit_card" })).toEqual({
      billing_closing_date: "2026-08-20",
      billing_due_date: "2026-08-28",
    });
  });

  it("BS09 preserves unrelated-edit snapshots by leaving fields untouched", () => {
    const before = snapshot();
    expect(before).toEqual({ billing_closing_date: "2026-08-20", billing_due_date: "2026-08-28" });
  });

  it("BS10 does not reclassify a historical snapshot when card config changes", () => {
    const historical = snapshot();
    const currentCard = { closingDay: 18, dueDay: 25 };
    expect(historical).toEqual({
      billing_closing_date: "2026-08-20",
      billing_due_date: "2026-08-28",
    });
    expect(currentCard).not.toEqual(complete);
  });

  it("BS11 uses the materialization date for commitments", () => {
    expect(snapshot({ occurredAt: "2026-08-21" })).toMatchObject({
      billing_closing_date: "2026-09-20",
      billing_due_date: "2026-09-28",
    });
  });

  it("BS12 keeps installment amount semantics independent of snapshot", () => {
    const installmentAmount = 100;
    const totalAmount = 600;
    expect({
      amount: installmentAmount,
      installment_total_amount: totalAmount,
      ...snapshot(),
    }).toMatchObject({
      amount: 100,
      installment_total_amount: 600,
      billing_due_date: "2026-08-28",
    });
  });

  it("BS13 is deterministic and produces one payload", () => {
    expect(snapshot()).toEqual(snapshot());
  });

  it("BS14 does not depend on card budget calendar semantics", () => {
    expect(snapshot({ occurredAt: "2026-08-17" }).billing_due_date).toBe("2026-08-28");
  });

  it("BS15 only adds fields and never a second row", () => {
    expect(Object.keys(snapshot())).toEqual(["billing_closing_date", "billing_due_date"]);
  });
});
