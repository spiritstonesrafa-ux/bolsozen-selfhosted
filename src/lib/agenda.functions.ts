import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

import { getLocalDateString, shiftCivilDate } from "@/lib/local-date";
import {
  advanceDate,
  installmentAmountFor,
  chargeCommitment,
  frequencyLabel,
  listCommitments,
  monthlyEquivalent,
  periodKeyFor,
  serializeCommitment,
  syncDueCommitments,
  type CommitmentRow,
  type Frequency,
} from "@/lib/commitments.server";

export type AgendaEvent = {
  period: string;
  id: string;
  date: string;
  description: string;
  category: string;
  amount: number;
  kind: string;
  tipo: "installment" | "recurring";
  label: string;
  installment: { current: number; total: number | null } | null;
};

function toEvent(row: CommitmentRow, date: string): AgendaEvent {
  const isInstallment = row.commitment_type === "installment";
  return {
    id: row.id,
    period: periodKeyFor(row, date),
    date,
    description: row.description,
    category: row.category,
    amount: installmentAmountFor(row),
    kind: row.transaction_kind,
    tipo: isInstallment ? "installment" : "recurring",
    label: frequencyLabel(row),
    installment: isInstallment
      ? { current: row.installment_current ?? 1, total: row.installment_total }
      : null,
  };
}

function addDays(iso: string, days: number): string {
  return shiftCivilDate(iso, days);
}

/**
 * Projeta as ocorrências futuras de um compromisso dentro de uma janela,
 * reutilizando exatamente a lógica de avanço de datas dos compromissos.
 */
function projectOccurrences(row: CommitmentRow, from: string, until: string): AgendaEvent[] {
  const events: AgendaEvent[] = [];
  if (!row.next_charge_at) return events;

  const isInstallment = row.commitment_type === "installment";
  const frequency = (isInstallment ? "monthly" : (row.frequency ?? "monthly")) as Frequency;
  let cursor = row.next_charge_at;
  let current = row.installment_current ?? 1;
  let guard = 0;

  while (cursor <= until && guard < 40) {
    guard += 1;
    if (isInstallment && row.installment_total && current > row.installment_total) break;
    if (cursor >= from) {
      const event = toEvent(isInstallment ? { ...row, installment_current: current } : row, cursor);
      events.push(event);
    }
    cursor = advanceDate(cursor, frequency, row.due_day);
    current += 1;
  }
  return events;
}

export const getAgenda = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    // Mantém as recorrências atrasadas em dia usando o fluxo existente.
    await syncDueCommitments(supabase, userId);

    const rows = await listCommitments(supabase);
    const today = getLocalDateString();
    const in7 = addDays(today, 7);
    const in30 = addDays(today, 30);

    const hoje: AgendaEvent[] = [];
    const atrasados: AgendaEvent[] = [];
    const proximos7: AgendaEvent[] = [];
    const proximos30: AgendaEvent[] = [];

    for (const row of rows) {
      const isPausedRecurring = row.commitment_type === "recurring" && !row.auto_generate;
      if (isPausedRecurring || !row.next_charge_at) continue;

      if (row.next_charge_at <= today) {
        const periodKey = periodKeyFor(row, row.next_charge_at);
        const { data: already, error } = await supabase
          .from("transactions")
          .select("id")
          .eq("commitment_id", row.id)
          .eq("period_key", periodKey)
          .maybeSingle();
        if (error) throw new Error(error.message);
        if (!already) {
          const event = toEvent(row, row.next_charge_at);
          if (row.next_charge_at === today) hoje.push(event);
          else atrasados.push(event);
        }
      }

      for (const event of projectOccurrences(row, addDays(today, 1), in30)) {
        proximos30.push(event);
        if (event.date <= in7) proximos7.push(event);
      }
    }

    const byDate = (a: AgendaEvent, b: AgendaEvent) => a.date.localeCompare(b.date);

    const parcelamentos = rows
      .filter((r) => r.commitment_type === "installment")
      .map(serializeCommitment);
    const recorrencias = rows
      .filter((r) => r.commitment_type === "recurring")
      .map(serializeCommitment);

    return {
      today,
      hoje: hoje.sort(byDate),
      atrasados: atrasados.sort(byDate),
      proximos7: proximos7.sort(byDate),
      proximos30: proximos30.sort(byDate),
      parcelamentos,
      recorrencias,
      totais: {
        hoje: hoje.reduce((s, e) => s + e.amount, 0),
        atrasados: atrasados.reduce((s, e) => s + e.amount, 0),
        proximos30: proximos30.reduce((s, e) => s + e.amount, 0),
        comprometimento_mensal: rows
          .filter(
            (r) =>
              r.transaction_kind === "expense" &&
              (r.commitment_type !== "recurring" || r.auto_generate),
          )
          .reduce((s, r) => s + monthlyEquivalent(r), 0),
      },
    };
  });

export const payCommitment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({ id: z.string().uuid(), date: z.string().date(), period: z.string().min(1).max(24) })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const rows = await listCommitments(context.supabase, { onlyActive: false });
    const row = rows.find((r) => r.id === data.id);
    if (!row) throw new Error("Compromisso não encontrado");
    if (
      !data.date ||
      !data.period ||
      row.next_charge_at !== data.date ||
      periodKeyFor(row, data.date) !== data.period ||
      data.date > getLocalDateString() ||
      !row.active ||
      (row.commitment_type === "recurring" && !row.auto_generate)
    ) {
      throw new Error("Essa ocorrência já foi processada ou mudou. Atualize a Agenda.");
    }
    const result = await chargeCommitment(context.supabase, context.userId, row, data.date);
    if (!result.ok) throw new Error(result.erro);
    return result;
  });

export const deactivateRecurringCommitment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: commitment, error } = await context.supabase
      .from("commitments")
      .update({
        active: false,
        auto_generate: false,
        updated_at: new Date().toISOString(),
      } as never)
      .eq("id", data.id)
      .eq("user_id", context.userId)
      .eq("commitment_type", "recurring")
      .eq("active", true)
      .select("id")
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!commitment) throw new Error("Recorr\u00eancia n\u00e3o encontrada ou j\u00e1 removida.");
    return { ok: true as const, id: commitment.id };
  });
