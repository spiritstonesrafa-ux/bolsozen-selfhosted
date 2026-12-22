import type { AuthedClient } from "@/lib/finance.server";
import { getMonthlyFinancialSummary } from "@/lib/financial-analytics-engine.server";
import {
  advanceDate,
  installmentAmountFor,
  listCommitments,
  type CommitmentRow,
  type Frequency,
} from "@/lib/commitments.server";
import {
  DEFAULT_APP_TIMEZONE,
  getLocalDateString,
  localMonthRange,
  shiftCivilDate,
  shiftCivilDateByMonths,
} from "@/lib/local-date";

export type ProjectionConfidence = "KNOWN";

export type KnownProjectionItem = {
  commitmentId: string;
  date: string;
  amount: number;
  description: string;
  category: string;
  kind: "expense";
  installmentNumber: number | null;
  installmentTotal: number | null;
};

export type KnownProjectionWindow = {
  startDate: string;
  endDate: string;
  total: number;
  count: number;
  items: KnownProjectionItem[];
};

export type FinancialProjectionSummary = {
  confidence: ProjectionConfidence;
  includesOnlyKnownCommitments: true;
  timezone: string;
  currentDate: string;
  next7Days: KnownProjectionWindow;
  next30Days: KnownProjectionWindow;
  remainingCurrentMonth: KnownProjectionWindow;
  nextMonth: KnownProjectionWindow;
  monthEndKnownProjection: {
    currentMonthResult: number;
    knownRemainingExpenses: number;
    resultAfterKnownCommitments: number;
  };
  diagnostics: {
    skippedCommitments: number;
  };
};

type ProjectionOptions = {
  now?: Date;
  timeZone?: string;
  currentMonthResult?: number;
  commitments?: CommitmentRow[];
};

type CivilWindow = { startDate: string; endDate: string };

function isCivilDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
  );
}

function emptyWindow(range: CivilWindow): KnownProjectionWindow {
  return { ...range, total: 0, count: 0, items: [] };
}

function addItem(window: KnownProjectionWindow, item: KnownProjectionItem) {
  if (item.date < window.startDate || item.date > window.endDate) return;
  if (
    window.items.some(
      (current) => current.commitmentId === item.commitmentId && current.date === item.date,
    )
  )
    return;
  window.items.push(item);
}

function finalizeWindow(window: KnownProjectionWindow): KnownProjectionWindow {
  const items = [...window.items].sort(
    (left, right) =>
      left.date.localeCompare(right.date) ||
      left.description.localeCompare(right.description) ||
      left.commitmentId.localeCompare(right.commitmentId),
  );
  return {
    ...window,
    items,
    count: items.length,
    total: items.reduce((sum, item) => sum + Math.round(item.amount * 100), 0) / 100,
  };
}

function occurrenceItem(
  row: CommitmentRow,
  date: string,
  installmentNumber: number | null,
): KnownProjectionItem {
  return {
    commitmentId: row.id,
    date,
    amount: installmentAmountFor(row, installmentNumber ?? undefined),
    description: row.description,
    category: row.category,
    kind: "expense",
    installmentNumber,
    installmentTotal: row.installment_total,
  };
}

function projectCommitment(
  row: CommitmentRow,
  range: CivilWindow,
  window: KnownProjectionWindow,
): boolean {
  if (!row.active || (row.commitment_type === "recurring" && !row.auto_generate)) return false;
  if (
    row.transaction_kind !== "expense" ||
    !Number.isFinite(Number(row.amount)) ||
    Number(row.amount) <= 0
  )
    return false;
  if (!isCivilDate(row.next_charge_at)) return false;

  const isInstallment = row.commitment_type === "installment";
  if (!isInstallment && row.commitment_type !== "recurring") return false;
  const frequency = (isInstallment ? "monthly" : (row.frequency ?? "monthly")) as Frequency;
  let cursor = row.next_charge_at;
  let installmentNumber = row.installment_current ?? 1;
  let guard = 0;

  while (cursor <= range.endDate && guard < 400) {
    guard += 1;
    if (isInstallment && row.installment_total && installmentNumber > row.installment_total) break;
    if (cursor >= range.startDate)
      addItem(window, occurrenceItem(row, cursor, isInstallment ? installmentNumber : null));
    if (isInstallment && row.installment_total && installmentNumber >= row.installment_total) break;
    const next = advanceDate(cursor, frequency, row.due_day);
    if (!isCivilDate(next) || next <= cursor) return false;
    cursor = next;
    if (isInstallment) installmentNumber += 1;
  }
  return guard < 400;
}

function projectWindow(rows: CommitmentRow[], range: CivilWindow): KnownProjectionWindow {
  const window = emptyWindow(range);
  let skippedCommitments = 0;
  for (const row of rows) if (!projectCommitment(row, range, window)) skippedCommitments += 1;
  return finalizeWindow(window);
}

function projectionWindows(now: Date, timeZone: string) {
  const currentDate = getLocalDateString(now, timeZone);
  const currentMonth = localMonthRange(now, timeZone);
  const nextMonthStart = shiftCivilDateByMonths(currentMonth.start, 1, 1);
  const nextMonthEnd = shiftCivilDate(shiftCivilDateByMonths(nextMonthStart, 1, 1), -1);
  return {
    currentDate,
    currentMonth,
    next7Days: { startDate: currentDate, endDate: shiftCivilDate(currentDate, 6) },
    next30Days: { startDate: currentDate, endDate: shiftCivilDate(currentDate, 29) },
    remainingCurrentMonth: { startDate: currentDate, endDate: currentMonth.end },
    nextMonth: { startDate: nextMonthStart, endDate: nextMonthEnd },
  };
}

export function buildKnownProjection(
  rows: CommitmentRow[],
  currentMonthResult: number,
  options: ProjectionOptions = {},
): FinancialProjectionSummary {
  const timeZone = options.timeZone ?? DEFAULT_APP_TIMEZONE;
  const windows = projectionWindows(options.now ?? new Date(), timeZone);
  const usableRows = rows.filter(
    (row) => row.active && !(row.commitment_type === "recurring" && !row.auto_generate),
  );
  const skippedCommitments = rows.filter(
    (row) =>
      !row.active ||
      (row.commitment_type === "recurring" && !row.auto_generate) ||
      row.transaction_kind !== "expense" ||
      !isCivilDate(row.next_charge_at) ||
      !Number.isFinite(Number(row.amount)) ||
      Number(row.amount) <= 0,
  ).length;
  const next7Days = projectWindow(usableRows, windows.next7Days);
  const next30Days = projectWindow(usableRows, windows.next30Days);
  const remainingCurrentMonth = projectWindow(usableRows, windows.remainingCurrentMonth);
  const nextMonth = projectWindow(usableRows, windows.nextMonth);
  return {
    confidence: "KNOWN",
    includesOnlyKnownCommitments: true,
    timezone: timeZone,
    currentDate: windows.currentDate,
    next7Days,
    next30Days,
    remainingCurrentMonth,
    nextMonth,
    monthEndKnownProjection: {
      currentMonthResult,
      knownRemainingExpenses: remainingCurrentMonth.total,
      resultAfterKnownCommitments:
        Math.round((currentMonthResult - remainingCurrentMonth.total) * 100) / 100,
    },
    diagnostics: { skippedCommitments },
  };
}

export async function getFinancialProjection(
  supabase: AuthedClient,
  userId: string,
  options: ProjectionOptions = {},
): Promise<FinancialProjectionSummary> {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone ?? DEFAULT_APP_TIMEZONE;
  const period = localMonthRange(now, timeZone);
  const [rows, currentMonthResult] = await Promise.all([
    options.commitments ?? listCommitments(supabase),
    options.currentMonthResult ?? getMonthlyFinancialSummary(supabase, period),
  ]);
  void userId;
  const currentBalance =
    typeof currentMonthResult === "number" ? currentMonthResult : currentMonthResult.balance;
  return buildKnownProjection(rows, currentBalance, { ...options, now, timeZone });
}
