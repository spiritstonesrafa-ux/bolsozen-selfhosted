import type { AuthedClient } from "@/lib/finance.server";
import {
  advanceDate,
  listCommitments,
  monthlyEquivalent,
  nextDueFromDay,
  updateCommitment,
  type CommitmentRow,
  type Frequency,
} from "@/lib/commitments.server";

export type RecurringResolution =
  | { status: "not_found" }
  | { status: "ambiguous"; rows: CommitmentRow[] }
  | { status: "resolved"; row: CommitmentRow };
export type RecurringOperation =
  { status: "ok"; row: CommitmentRow } | { status: "error"; message: string };

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}
export function normalizeRecurringReference(value: string): string {
  return fold(value).replace(/\s+/g, " ").trim();
}
export async function listRecurring(
  supabase: AuthedClient,
  options: { includePaused?: boolean } = {},
) {
  const rows = await listCommitments(supabase, { onlyActive: options.includePaused === false });
  return rows.filter((row) => row.commitment_type === "recurring");
}
export async function resolveRecurring(
  supabase: AuthedClient,
  reference: string,
): Promise<RecurringResolution> {
  const term = normalizeRecurringReference(reference);
  if (!term) return { status: "not_found" };
  const rows = await listRecurring(supabase, { includePaused: true });
  const candidates = rows.filter((row) =>
    normalizeRecurringReference(row.description + " " + row.category).includes(term),
  );
  if (!candidates.length) return { status: "not_found" };
  if (candidates.length > 1) return { status: "ambiguous", rows: candidates.slice(0, 5) };
  return { status: "resolved", row: candidates[0]! };
}
async function patchRecurring(
  supabase: AuthedClient,
  row: CommitmentRow,
  patch: Parameters<typeof updateCommitment>[2],
): Promise<RecurringOperation> {
  const result = await updateCommitment(supabase, row.id, patch);
  return result.ok
    ? { status: "ok", row: result.compromisso as unknown as CommitmentRow }
    : { status: "error", message: result.erro };
}
export function nextRecurringDate(day: number, frequency = "monthly"): string {
  if (frequency === "weekly") return nextDueFromDay(day, "weekly");
  if (frequency === "quarterly" || frequency === "yearly") return nextDueFromDay(day, frequency);
  return nextDueFromDay(day, "monthly");
}
export function recurringMonthlyTotal(rows: CommitmentRow[]): number {
  return rows
    .filter((row) => row.active && row.auto_generate && row.transaction_kind === "expense")
    .reduce((sum, row) => sum + monthlyEquivalent(row), 0);
}
export function recurringAnnualTotal(rows: CommitmentRow[]): number {
  return recurringMonthlyTotal(rows) * 12;
}
export function mostExpensiveRecurring(rows: CommitmentRow[]): CommitmentRow | null {
  return (
    rows
      .filter((row) => row.active && row.auto_generate)
      .sort((a, b) => monthlyEquivalent(b) - monthlyEquivalent(a))[0] ?? null
  );
}
export function recurringDisplay(row: CommitmentRow): string {
  const status = row.auto_generate ? "" : " (pausada)";
  const day = row.due_day ? ", dia " + row.due_day : "";
  return (
    row.description +
    status +
    " ? " +
    new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
      Number(row.amount),
    ) +
    day
  );
}
export function recurringNextDate(row: CommitmentRow): string | null {
  return (
    row.next_charge_at ??
    (row.due_day ? nextRecurringDate(row.due_day, row.frequency ?? "monthly") : null)
  );
}
export async function updateRecurringAmount(
  supabase: AuthedClient,
  row: CommitmentRow,
  amount: number,
) {
  return patchRecurring(supabase, row, { valor: amount });
}
function avoidAlreadyChargedPeriod(
  candidate: string,
  row: CommitmentRow,
  frequency: Frequency,
  dueDay: number,
): string {
  const last = row.last_charge_at;
  if (!last) return candidate;
  const samePeriod =
    frequency === "weekly"
      ? last === candidate
      : frequency === "yearly"
        ? last.slice(0, 4) === candidate.slice(0, 4)
        : last.slice(0, 7) === candidate.slice(0, 7);
  return samePeriod ? advanceDate(candidate, frequency, dueDay) : candidate;
}
export async function updateRecurringDay(supabase: AuthedClient, row: CommitmentRow, day: number) {
  const frequency = (row.frequency ?? "monthly") as Frequency;
  const next = avoidAlreadyChargedPeriod(nextRecurringDate(day, frequency), row, frequency, day);
  return patchRecurring(supabase, row, {
    dia_vencimento: day,
    proxima_cobranca: next,
  });
}
export async function pauseRecurring(supabase: AuthedClient, row: CommitmentRow) {
  return patchRecurring(supabase, row, { ativo: true, gerar_automaticamente: false });
}
export async function resumeRecurring(supabase: AuthedClient, row: CommitmentRow) {
  const frequency = (row.frequency ?? "monthly") as Frequency;
  const next = row.due_day
    ? avoidAlreadyChargedPeriod(
        nextRecurringDate(row.due_day, frequency),
        row,
        frequency,
        row.due_day,
      )
    : undefined;
  return patchRecurring(supabase, row, {
    ativo: true,
    gerar_automaticamente: true,
    ...(next ? { proxima_cobranca: next } : {}),
  });
}
export function recurringMonthlyEquivalent(row: CommitmentRow): number {
  return monthlyEquivalent(row);
}
