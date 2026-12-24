import assert from "node:assert/strict";
import { it } from "vitest";
import { buildKnownProjection } from "./financial-projection-engine.server";
import type { CommitmentRow } from "./commitments.server";
it("projects installments and recurring commitments in civil windows", () => {
  const row = (
    id: string,
    date: string,
    amount: number,
    extra: Partial<CommitmentRow> = {},
  ): CommitmentRow => ({
    payment_method: null,
    card_id: null,
    id,
    commitment_type: "recurring",
    transaction_kind: "expense",
    description: id,
    category: "Outros",
    amount,
    frequency: "monthly",
    due_day: null,
    installment_total: null,
    installment_current: null,
    installment_total_amount: null,
    first_charge_at: date,
    next_charge_at: date,
    last_charge_at: null,
    active: true,
    auto_generate: true,
    ...extra,
  });
  const now = new Date("2026-08-10T12:00:00Z");
  const forecast = buildKnownProjection(
    [row("linked", "2026-08-15", 80), row("due", "2026-08-16", 15)],
    -20,
    { now, scheduledBalance: 120, recordedCharges: ["linked/2026-08-15"] },
  );
  assert.equal(forecast.remainingCurrentMonth.total, 15);
  assert.equal(forecast.monthEndKnownProjection.resultAfterKnownCommitments, 85);
  const rows = [
    row("single", "2026-08-15", 100),
    row("outside7", "2026-08-20", 50),
    row("weekly", "2026-08-12", 50, { frequency: "weekly" }),
    row("next-month", "2026-09-05", 120),
    row("month-end", "2026-08-31", 80, { due_day: 31 }),
    row("quarterly", "2026-08-31", 90, { frequency: "quarterly", due_day: 31 }),
    row("yearly", "2026-12-31", 200, { frequency: "yearly", due_day: 31 }),
    row("installment", "2026-08-15", 210, {
      commitment_type: "installment",
      frequency: "monthly",
      due_day: 15,
      installment_current: 3,
      installment_total: 5,
    }),
    row("paused", "2026-08-15", 10, { auto_generate: false }),
    row("inactive", "2026-08-15", 10, { active: false }),
    row("income", "2026-08-15", 1000, { transaction_kind: "income" }),
    row("malformed", "not-a-date", 10),
  ];
  const projection = buildKnownProjection(rows, 1800, { now });
  assert.equal(projection.confidence, "KNOWN");
  assert.equal(projection.includesOnlyKnownCommitments, true);
  assert.equal(projection.next7Days.startDate, "2026-08-10");
  assert.equal(projection.next7Days.endDate, "2026-08-16");
  assert.equal(projection.next7Days.total, 360);
  assert.equal(projection.next30Days.total, 850);
  assert.equal(projection.remainingCurrentMonth.total, 680);
  assert.equal(projection.nextMonth.total, 810);
  assert.equal(projection.monthEndKnownProjection.knownRemainingExpenses, 680);
  assert.equal(projection.monthEndKnownProjection.resultAfterKnownCommitments, 1120);
  assert.equal(
    projection.next30Days.items.filter((item) => item.commitmentId === "weekly").length,
    4,
  );
  const installmentNumbers = [...projection.next30Days.items, ...projection.nextMonth.items]
    .filter((item) => item.commitmentId === "installment")
    .map((item) => item.installmentNumber);
  assert.deepEqual(installmentNumbers, [3, 4]);
  assert.equal(
    projection.nextMonth.items.some(
      (item) => item.commitmentId === "installment" && item.installmentNumber === 4,
    ),
    true,
  );
  assert.equal(
    projection.next30Days.items.some((item) => item.commitmentId === "paused"),
    false,
  );
  assert.equal(
    projection.next30Days.items.some((item) => item.commitmentId === "inactive"),
    false,
  );
  assert.equal(
    projection.next30Days.items.some((item) => item.commitmentId === "income"),
    false,
  );
  assert.equal(
    projection.next30Days.items.some((item) => item.commitmentId === "malformed"),
    false,
  );
  assert.equal(projection.diagnostics.skippedCommitments, 4);
  assert.equal(
    projection.next30Days.items.every(
      (item, index, items) => index === 0 || items[index - 1]!.date <= item.date,
    ),
    true,
  );

  const negative = buildKnownProjection([row("expensive", "2026-08-15", 850)], 500, { now });
  assert.equal(negative.monthEndKnownProjection.resultAfterKnownCommitments, -350);
  const monthEnd = buildKnownProjection([row("february", "2026-02-28", 100, { due_day: 31 })], 0, {
    now: new Date("2026-01-10T12:00:00Z"),
  });
  assert.equal(monthEnd.nextMonth.items[0]!.date, "2026-02-28");
  const utcRollover = buildKnownProjection([row("rollover", "2026-08-31", 100)], 0, {
    now: new Date("2026-09-01T00:30:00Z"),
  });
  assert.equal(utcRollover.currentDate, "2026-08-31");
  assert.equal(utcRollover.next7Days.total, 100);
  const yearRollover = buildKnownProjection([row("new-year", "2026-12-31", 100)], 0, {
    now: new Date("2027-01-01T01:00:00Z"),
  });
  assert.equal(yearRollover.currentDate, "2026-12-31");
  assert.equal(yearRollover.remainingCurrentMonth.total, 100);

  const boundaryProjection = buildKnownProjection(
    [
      row("next7-boundary-in", "2026-08-16", 10),
      row("next7-boundary-out", "2026-08-17", 20),
      row("next30-boundary-in", "2026-09-08", 30),
      row("next30-boundary-out", "2026-09-09", 40),
    ],
    0,
    { now },
  );
  assert.equal(
    boundaryProjection.next7Days.items.some((item) => item.commitmentId === "next7-boundary-in"),
    true,
  );
  assert.equal(
    boundaryProjection.next7Days.items.some((item) => item.commitmentId === "next7-boundary-out"),
    false,
  );
  assert.equal(
    boundaryProjection.next30Days.items.some((item) => item.commitmentId === "next30-boundary-in"),
    true,
  );
  assert.equal(
    boundaryProjection.next30Days.items.some((item) => item.commitmentId === "next30-boundary-out"),
    false,
  );

  const materializationToday = buildKnownProjection(
    [
      row("today-not-materialized", "2026-08-13", 75),
      row("today-already-materialized", "2026-09-13", 90),
    ],
    0,
    { now: new Date("2026-08-13T12:00:00Z") },
  );
  assert.equal(
    materializationToday.remainingCurrentMonth.items.some(
      (item) => item.commitmentId === "today-not-materialized" && item.date === "2026-08-13",
    ),
    true,
  );
  assert.equal(
    materializationToday.remainingCurrentMonth.items.some(
      (item) => item.commitmentId === "today-already-materialized" && item.date === "2026-08-13",
    ),
    false,
  );

  const emptyProjection = buildKnownProjection([], 1234, { now });
  assert.equal(emptyProjection.next7Days.total, 0);
  assert.equal(emptyProjection.next30Days.total, 0);
  assert.equal(emptyProjection.remainingCurrentMonth.total, 0);
  assert.equal(emptyProjection.nextMonth.total, 0);
});
