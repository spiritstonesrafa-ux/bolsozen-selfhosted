import type { Json } from "@/integrations/supabase/types";
import { readAllById } from "./read-pages.server";
import { z } from "zod";
import type { AuthedClient } from "@/lib/finance.server";

import {
  civilDateWithDay,
  getLocalDateString,
  localMonthRange,
  shiftCivilDate,
  shiftCivilDateByMonths,
} from "@/lib/local-date";
import {
  financialCategorySchema,
  financialDateSchema,
  positiveAmountSchema,
} from "@/lib/financial-validation";
import {
  paymentSelectionSchema,
  validatePaymentSelection,
  type PaymentMethod,
  type PaymentSelection,
} from "@/lib/payment-methods";
import { assertActiveOwnedCreditCard } from "@/lib/credit-cards.server";
import { resolveBillingSnapshot } from "@/lib/billing-snapshot.server";
import {
  assertPostCutoverCashMovement,
  getCashBalanceSettings,
  localDateAtActivation,
} from "@/lib/cash-balance.server";
import { sanitizePostgrestSearchTerm } from "@/lib/postgrest-search.server";

/**
 * Compromissos Financeiros — arquitetura unificada para:
 *  - parcelamentos (installment): número finito de cobranças
 *  - recorrências (recurring): cobranças periódicas sem fim obrigatório
 *
 * Escalável: novos tipos (seguro, IPVA, aluguel, financiamento, lembrete sem
 * valor) só precisam de uma nova frequência ou de um novo commitment_type,
 * sem reescrever a lógica de vencimento, geração e lembretes.
 */

export const FREQUENCIES = ["weekly", "monthly", "quarterly", "yearly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export const commitmentInputSchema = z
  .object({
    tipo: z.enum(["installment", "recurring"]).default("recurring"),
    descricao: z.string().trim().min(1),
    categoria: financialCategorySchema.default("Outros"),
    valor: positiveAmountSchema,
    natureza: z.enum(["expense", "income"]).default("expense"),
    frequencia: z.enum(FREQUENCIES).optional(),
    dia_vencimento: z.number().int().min(1).max(31).optional(),
    primeira_cobranca: financialDateSchema,
    proxima_cobranca: financialDateSchema,
    total_parcelas: z.number().int().min(2).optional(),
    parcela_atual: z.number().int().positive().optional(),
    valor_total: positiveAmountSchema.optional(),
    gerar_automaticamente: z.boolean().optional(),
    payment_method: z.enum(["pix", "cash", "debit_card", "credit_card"]).nullable().optional(),
    card_id: z.guid().nullable().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.payment_method === "credit_card" && !input.card_id) {
      ctx.addIssue({
        code: "custom",
        path: ["card_id"],
        message: "Crédito precisa de um cartão.",
      });
    }
    if (input.card_id && input.payment_method !== "credit_card") {
      ctx.addIssue({
        code: "custom",
        path: ["card_id"],
        message: "Cartão só pode ser usado no crédito.",
      });
    }
    if (input.tipo !== "installment") return;
    if (
      input.total_parcelas &&
      Math.round(100 * (input.valor_total ?? input.valor * input.total_parcelas)) <
        input.total_parcelas
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["valor_total"],
        message: "Cada parcela deve ter ao menos um centavo.",
      });
    }
    if (input.total_parcelas === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["total_parcelas"],
        message: "Parcelamentos precisam informar pelo menos 2 parcelas.",
      });
    }
    if (
      input.parcela_atual !== undefined &&
      input.total_parcelas !== undefined &&
      input.parcela_atual > input.total_parcelas
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["parcela_atual"],
        message: "A parcela atual nao pode ser maior que o total.",
      });
    }
  });
export type CommitmentInput = z.infer<typeof commitmentInputSchema>;

/** Backend-only extension point; the AI tool schema remains unchanged in 23B2. */
export const commitmentPaymentSchema = paymentSelectionSchema;
export function validateCommitmentPayment(input: PaymentSelection): PaymentSelection {
  return validatePaymentSelection(input);
}

export type CommitmentRow = {
  id: string;
  operation_id?: string | null;
  commitment_type: string;
  transaction_kind: string;
  description: string;
  category: string;
  amount: number | string;
  frequency: string | null;
  due_day: number | null;
  installment_total: number | null;
  installment_current: number | null;
  installment_total_amount: number | string | null;
  first_charge_at: string | null;
  next_charge_at: string | null;
  last_charge_at: string | null;
  active: boolean;
  auto_generate: boolean;
  payment_method: PaymentMethod | null;
  card_id: string | null;
};

const SELECT =
  "id, operation_id, commitment_type, transaction_kind, description, category, amount, frequency, due_day, installment_total, installment_current, installment_total_amount, first_charge_at, next_charge_at, last_charge_at, active, auto_generate, payment_method, card_id";

/* ------------------------------------------------------------------ datas */

/** Avança uma data conforme a frequência do compromisso. */
export function advanceDate(iso: string, frequency: Frequency, dueDay?: number | null): string {
  if (frequency === "weekly") return shiftCivilDate(iso, 7);
  const step = frequency === "monthly" ? 1 : frequency === "quarterly" ? 3 : 12;
  const day = dueDay ?? Number(iso.slice(8, 10));
  return shiftCivilDateByMonths(iso, step, day);
}

/** Primeira data futura (ou hoje) para um dia de vencimento mensal. */
export function nextDueFromDay(dueDay: number, frequency: Frequency = "monthly"): string {
  const now = getLocalDateString();
  if (frequency === "weekly") return now;
  const thisPeriod = civilDateWithDay(now, dueDay);
  if (thisPeriod >= now) return thisPeriod;
  return advanceDate(thisPeriod, frequency, dueDay);
}

/** Chave única do período cobrado — impede cobrança duplicada. */
export function periodKeyFor(row: CommitmentRow, chargeISO: string): string {
  if (row.commitment_type === "installment") {
    return `p${row.installment_current ?? 1}`;
  }
  const frequency = (row.frequency ?? "monthly") as Frequency;
  if (frequency === "weekly") return chargeISO;
  if (frequency === "yearly") return chargeISO.slice(0, 4);
  return chargeISO.slice(0, 7);
}

export function frequencyLabel(row: CommitmentRow): string {
  if (row.commitment_type === "installment") {
    return `${row.installment_current ?? 1}/${row.installment_total ?? "?"}`;
  }
  if (row.due_day) return `Dia ${row.due_day}`;
  switch (row.frequency) {
    case "weekly":
      return "Semanal";
    case "quarterly":
      return "Trimestral";
    case "yearly":
      return "Anual";
    default:
      return "Mensal";
  }
}

export function monthlyEquivalent(row: CommitmentRow): number {
  const amount = installmentAmountFor(row);
  switch (row.commitment_type === "installment" ? "monthly" : (row.frequency ?? "monthly")) {
    case "weekly":
      return amount * 4.33;
    case "quarterly":
      return amount / 3;
    case "yearly":
      return amount / 12;
    default:
      return amount;
  }
}

export function yearlyEquivalent(row: CommitmentRow): number {
  return monthlyEquivalent(row) * 12;
}

/* --------------------------------------------------------------- consultas */

export async function listCommitments(
  supabase: AuthedClient,
  options: { term?: string | undefined; onlyActive?: boolean } = {},
): Promise<CommitmentRow[]> {
  const term = sanitizePostgrestSearchTerm(options.term ?? "");
  const rows = await readAllById((after) => {
    let query = supabase
      .from("commitments")
      .select(SELECT, { count: "exact" })
      .order("id")
      .limit(1000);
    if (options.onlyActive !== false) query = query.eq("active", true);
    if (term) {
      const like = "%" + term + "%";
      query = query.or("description.ilike." + like + ",category.ilike." + like);
    }
    return after ? query.gt("id", after) : query;
  });
  return rows.sort((a, b) =>
    (a.next_charge_at ?? "9999").localeCompare(b.next_charge_at ?? "9999"),
  ) as CommitmentRow[];
}

export function describeCommitment(row: CommitmentRow): string {
  const base = `${row.description} — ${installmentAmountFor(row).toFixed(2)} (${row.category}, ${frequencyLabel(row)})`;
  const next = row.next_charge_at ? `, próxima ${row.next_charge_at}` : "";
  const remaining =
    row.commitment_type === "installment" && row.installment_total
      ? `, faltam ${Math.max(0, row.installment_total - (row.installment_current ?? 1) + 1)} parcelas`
      : "";
  return `${base}${next}${remaining} [id ${row.id}]`;
}

export function serializeCommitment(row: CommitmentRow) {
  const total = row.installment_total ?? 0;
  const current = row.installment_current ?? 1;
  const restantes = row.commitment_type === "installment" ? Math.max(0, total - current + 1) : null;
  return {
    id: row.id,
    tipo: row.commitment_type === "installment" ? "parcelamento" : "recorrencia",
    descricao: row.description,
    categoria: row.category,
    valor: installmentAmountFor(row),
    natureza: row.transaction_kind,
    frequencia: row.frequency,
    rotulo: frequencyLabel(row),
    dia_vencimento: row.due_day,
    primeira_cobranca: row.first_charge_at,
    proxima_cobranca: row.next_charge_at,
    ultima_cobranca: row.last_charge_at,
    ativo: row.active,
    gerar_automaticamente: row.auto_generate,
    parcela_atual: row.commitment_type === "installment" ? current : null,
    total_parcelas: row.commitment_type === "installment" ? total : null,
    parcelas_restantes: restantes,
    valor_restante: restantes === null ? null : outstandingCents(row, current) / 100,
    valor_total: row.installment_total_amount ? Number(row.installment_total_amount) : null,
    termino_previsto:
      row.commitment_type === "installment" && restantes && row.next_charge_at
        ? projectEnd(row, restantes)
        : null,
    custo_mensal_equivalente: monthlyEquivalent(row),
    custo_anual_equivalente: yearlyEquivalent(row),
  };
}

function projectEnd(row: CommitmentRow, remaining: number): string | null {
  if (!row.next_charge_at) return null;
  let cursor = row.next_charge_at;
  for (let i = 1; i < remaining; i += 1) {
    cursor = advanceDate(cursor, "monthly", row.due_day);
  }
  return cursor;
}

/* ----------------------------------------------------------------- escrita */

function commitmentFields(userId: string, input: CommitmentInput, operationId?: string) {
  const isInstallment = input.tipo === "installment";
  const frequency: Frequency = isInstallment ? "monthly" : (input.frequencia ?? "monthly");
  const dueDay =
    input.dia_vencimento ??
    (input.primeira_cobranca ? Number(input.primeira_cobranca.slice(8, 10)) : null);

  const next =
    input.proxima_cobranca ??
    input.primeira_cobranca ??
    (dueDay ? nextDueFromDay(dueDay, frequency) : getLocalDateString());

  return {
    user_id: userId,
    operation_id: operationId ?? null,
    commitment_type: input.tipo,
    transaction_kind: input.natureza,
    description: input.descricao,
    category: input.categoria,
    amount: input.valor,
    frequency,
    due_day: dueDay,
    installment_total: isInstallment ? (input.total_parcelas ?? null) : null,
    installment_current: isInstallment ? (input.parcela_atual ?? 1) : null,
    installment_total_amount: input.valor_total ?? null,
    first_charge_at: input.primeira_cobranca ?? next,
    next_charge_at: next,
    auto_generate: input.gerar_automaticamente ?? true,
    payment_method: input.payment_method ?? null,
    card_id: input.card_id ?? null,
  };
}

export async function createCommitment(
  supabase: AuthedClient,
  userId: string,
  input: CommitmentInput,
  operationId?: string,
) {
  if (input.payment_method === "credit_card" && input.card_id) {
    await assertActiveOwnedCreditCard(supabase, userId, input.card_id);
  }

  const { data, error } = await supabase
    .from("commitments")
    .insert(commitmentFields(userId, input, operationId) as never)
    .select(SELECT)
    .maybeSingle();

  if (error || !data)
    return {
      ok: false as const,
      code: error?.code,
      erro: error?.message ?? "Falha ao criar compromisso.",
    };
  return { ok: true as const, compromisso: serializeCommitment(data as unknown as CommitmentRow) };
}

// Preserve existing valid splits. If the rounded regular installment would
// exhaust the total, distribute the remainder across the first installments.
function outstandingCents(row: CommitmentRow, first: number) {
  const count = row.installment_total!;
  const total = Math.round(
    Number(row.installment_total_amount ?? Number(row.amount) * count) * 100,
  );
  if (first > count) return 0;
  if (total < count) throw new Error("O valor total não cobre um centavo por parcela.");
  const regular = Math.round(total / count);
  const paid = first - 1;
  if (regular * (count - 1) < total) return total - paid * regular;
  return total - paid * Math.floor(total / count) - Math.min(paid, total % count);
}
export function installmentAmountFor(row: CommitmentRow, installmentNumber?: number): number {
  if (row.commitment_type !== "installment" || !row.installment_total) return Number(row.amount);
  const current = installmentNumber ?? row.installment_current ?? 1;
  return (outstandingCents(row, current) - outstandingCents(row, current + 1)) / 100;
}

export type InstallmentPurchaseResult =
  | {
      ok: true;
      duplicate: boolean;
      compromissoId: string;
      transacao_id?: string;
      parcela_materializada: boolean;
      parcela_atual: number;
      total_parcelas: number;
    }
  | { ok: false; erro: string };

type Purchase = ReturnType<typeof commitmentFields>;
type Command = {
  purchase?: Purchase;
  confirmed?: boolean;
  expected?: CommitmentRow;
  transaction?: Record<string, unknown>;
  advance?: Record<string, unknown>;
  skipOld?: boolean;
};
async function applyEvent(supabase: AuthedClient, command: Command) {
  const { data, error } = await supabase.rpc("apply_commitment_event", {
    p_request: command as unknown as Json,
  });
  if (error) return { ok: false as const, erro: error.message };
  const receipt = z
    .object({
      id: z.string(),
      tx: z.string().nullish(),
      current: z.number().nullish(),
      replayed: z.boolean(),
    })
    .safeParse(data);
  if (!receipt.success) throw new Error("Recibo inválido. Confira a Agenda.");
  return { ok: true as const, ...receipt.data };
}

// The database checks for similar purchases under a per-user lock and commits
// the purchase, any first charge and the receipt as a single transaction.
export async function createInstallmentPurchase(
  supabase: AuthedClient,
  userId: string,
  input: CommitmentInput,
  options: { operationId?: string; confirmed?: boolean } = {},
): Promise<InstallmentPurchaseResult> {
  const checked = commitmentInputSchema.safeParse(input);
  if (!checked.success || input.tipo !== "installment" || !input.total_parcelas)
    return { ok: false, erro: "Confira as parcelas e o valor total da compra." };
  const purchase = commitmentFields(
    userId,
    checked.data,
    options.operationId ?? crypto.randomUUID(),
  );
  const command = { purchase, confirmed: options.confirmed ?? false };
  const row: CommitmentRow = { ...purchase, id: "", active: true, last_charge_at: null };
  const due = purchase.next_charge_at;
  const event =
    due <= getLocalDateString() ? await prepareCharge(supabase, userId, row, due) : null;
  if (event && !event.ok) return event;
  const result = await applyEvent(supabase, {
    ...command,
    ...(event ? { transaction: event.transaction, advance: event.advance } : {}),
  });
  if (!result.ok) return result;
  return {
    ok: true,
    duplicate: result.replayed,
    compromissoId: result.id,
    ...(result.tx ? { transacao_id: result.tx } : {}),
    parcela_materializada: !!result.tx && !result.replayed,
    parcela_atual: result.current ?? 1,
    total_parcelas: input.total_parcelas,
  };
}

export const commitmentPatchSchema = z.object({
  descricao: z.string().trim().min(1).optional(),
  categoria: financialCategorySchema.optional(),
  valor: positiveAmountSchema.optional(),
  frequencia: z.enum(FREQUENCIES).optional(),
  dia_vencimento: z.number().int().min(1).max(31).optional(),
  proxima_cobranca: financialDateSchema,
  parcela_atual: z.number().int().positive().optional(),
  total_parcelas: z.number().int().min(2).optional(),
  gerar_automaticamente: z.boolean().optional(),
  ativo: z.boolean().optional(),
  payment_method: z.enum(["pix", "cash", "debit_card", "credit_card"]).nullable().optional(),
  card_id: z.guid().nullable().optional(),
});

export async function updateCommitment(
  supabase: AuthedClient,
  id: string,
  patch: z.infer<typeof commitmentPatchSchema>,
) {
  const changes: Record<string, unknown> = {};
  const needsInstallmentCheck =
    patch.valor !== undefined ||
    patch.parcela_atual !== undefined ||
    patch.total_parcelas !== undefined;
  if (patch.payment_method !== undefined || patch.card_id !== undefined || needsInstallmentCheck) {
    const { data: current, error: currentError } = await supabase
      .from("commitments")
      .select(
        "user_id, transaction_kind, payment_method, card_id, commitment_type, amount, installment_current, installment_total",
      )
      .eq("id", id)
      .maybeSingle();
    if (currentError || !current) return { ok: false as const, erro: "Compromisso não encontrado" };
    const currentRow = current as unknown as {
      user_id: string;
      transaction_kind: "income" | "expense";
      payment_method: PaymentMethod | null;
      card_id: string | null;
      commitment_type?: "installment" | "recurring";
      amount?: number;
      installment_current?: number | null;
      installment_total?: number | null;
    };
    if (patch.payment_method !== undefined || patch.card_id !== undefined) {
      const selection = validateCommitmentPayment({
        kind: currentRow.transaction_kind,
        paymentMethod:
          patch.payment_method !== undefined ? patch.payment_method : currentRow.payment_method,
        cardId:
          patch.payment_method !== undefined && patch.payment_method !== "credit_card"
            ? null
            : patch.card_id !== undefined
              ? patch.card_id
              : currentRow.card_id,
      });
      if (selection.paymentMethod === "credit_card" && selection.cardId) {
        await assertActiveOwnedCreditCard(supabase, currentRow.user_id, selection.cardId);
      }
      changes["payment_method"] = selection.paymentMethod;
      changes["card_id"] = selection.cardId;
    }
    if (needsInstallmentCheck && currentRow.commitment_type === "installment") {
      const nextCurrent = patch.parcela_atual ?? currentRow.installment_current ?? 1;
      const nextTotal = patch.total_parcelas ?? currentRow.installment_total;
      if (nextTotal !== null && nextTotal !== undefined && nextCurrent > nextTotal) {
        return {
          ok: false as const,
          erro: "A parcela atual não pode ser maior que o total de parcelas.",
        };
      }
      if (
        (patch.valor !== undefined || patch.total_parcelas !== undefined) &&
        nextTotal !== null &&
        nextTotal !== undefined
      ) {
        const nextAmount = patch.valor ?? Number(currentRow.amount ?? 0);
        changes["installment_total_amount"] = Math.round(nextAmount * nextTotal * 100) / 100;
      }
    }
  }
  if (patch.descricao !== undefined) changes["description"] = patch.descricao;
  if (patch.categoria !== undefined) changes["category"] = patch.categoria;
  if (patch.valor !== undefined) changes["amount"] = patch.valor;
  if (patch.frequencia !== undefined) changes["frequency"] = patch.frequencia;
  if (patch.dia_vencimento !== undefined) changes["due_day"] = patch.dia_vencimento;
  if (patch.proxima_cobranca !== undefined) changes["next_charge_at"] = patch.proxima_cobranca;
  if (patch.parcela_atual !== undefined) changes["installment_current"] = patch.parcela_atual;
  if (patch.total_parcelas !== undefined) changes["installment_total"] = patch.total_parcelas;
  if (patch.gerar_automaticamente !== undefined)
    changes["auto_generate"] = patch.gerar_automaticamente;
  if (patch.ativo !== undefined) changes["active"] = patch.ativo;
  changes["updated_at"] = new Date().toISOString();

  const { data, error } = await supabase
    .from("commitments")
    .update(changes as never)
    .eq("id", id)
    .select(SELECT)
    .maybeSingle();

  if (error) return { ok: false as const, erro: error.message };
  if (!data) return { ok: false as const, erro: "Compromisso não encontrado" };
  return { ok: true as const, compromisso: serializeCommitment(data as unknown as CommitmentRow) };
}

/* ------------------------------------------------- cobrança / lançamentos */

/**
 * Registra a cobrança de um compromisso criando o lançamento correspondente
 * e avançando o compromisso. Nunca duplica: se já existir lançamento para o
 * período, apenas devolve o existente.
 */
export async function chargeCommitment(
  supabase: AuthedClient,
  userId: string,
  row: CommitmentRow,
  chargeISO?: string,
) {
  const charge = chargeISO ?? row.next_charge_at;
  if (
    !charge ||
    charge !== row.next_charge_at ||
    !row.active ||
    (row.commitment_type === "recurring" && !row.auto_generate)
  )
    return { ok: false as const, erro: "O compromisso mudou ou está inativo. Atualize a Agenda." };
  const event = await prepareCharge(supabase, userId, row, charge);
  if (!event.ok) return event;
  const result = await applyEvent(supabase, {
    expected: row,
    transaction: event.transaction,
    advance: event.advance,
  });
  if (!result.ok) return result;
  if (!result.tx) throw new Error("Lançamento não confirmado.");
  return {
    ok: true as const,
    duplicado: result.replayed,
    transacao_id: result.tx,
    valor: event.transaction.amount,
    descricao: row.description,
    data: charge,
    parcela_registrada: event.transaction.installment_number,
    total_parcelas: row.installment_total,
    proxima_cobranca: event.advance.next_charge_at,
    concluido: !event.advance.active,
  };
}

async function prepareCharge(
  supabase: AuthedClient,
  userId: string,
  row: CommitmentRow,
  charge: string,
) {
  const periodKey = periodKeyFor(row, charge);

  const isInstallment = row.commitment_type === "installment";
  const current = row.installment_current ?? 1;

  let billing;
  let installmentAmount: number;
  try {
    billing = await resolveBillingSnapshot(supabase, userId, {
      kind: row.transaction_kind,
      paymentMethod: row.payment_method,
      cardId: row.card_id,
      occurredAt: charge,
    });
    installmentAmount = installmentAmountFor(row, current);
    await assertPostCutoverCashMovement(supabase, userId, {
      kind: row.transaction_kind as "income" | "expense",
      amount: installmentAmount,
      paymentMethod: row.payment_method,
      occurredAt: charge,
    });
  } catch (error) {
    return {
      ok: false as const,
      erro: error instanceof Error ? error.message : "Não foi possível validar o cartão e o caixa.",
    };
  }

  const transaction = {
    user_id: userId,
    kind: row.transaction_kind,
    amount: installmentAmount,
    category: row.category,
    description: row.description,
    occurred_at: charge,
    parceled: isInstallment,
    installment_number: isInstallment ? current : null,
    installment_total: isInstallment ? row.installment_total : null,
    installment_total_amount: row.installment_total_amount
      ? Number(row.installment_total_amount)
      : null,
    period_key: periodKey,
    recurrence_label: isInstallment ? null : frequencyLabel(row),
    payment_method: row.payment_method,
    card_id: row.card_id,
    ...billing,
  };
  const frequency = (isInstallment ? "monthly" : (row.frequency ?? "monthly")) as Frequency;
  const nextCharge = advanceDate(charge, frequency, row.due_day);
  const finished =
    isInstallment && row.installment_total ? current >= row.installment_total : false;

  const advance = {
    last_charge_at: charge,
    next_charge_at: finished ? null : nextCharge,
    active: !finished,
    ...(isInstallment && !finished ? { installment_current: current + 1 } : {}),
  };
  return { ok: true as const, transaction, advance };
}

/** Compromissos que vencem hoje (usados nos lembretes inteligentes). */
export async function dueToday(supabase: AuthedClient, commitments?: CommitmentRow[]) {
  const today = getLocalDateString();
  const rows = commitments ?? (await listCommitments(supabase));
  const due = rows.filter((r) => r.next_charge_at && r.next_charge_at <= today);

  const pending: CommitmentRow[] = [];
  for (const row of due) {
    const periodKey = periodKeyFor(row, row.next_charge_at!);
    const { data, error } = await supabase
      .from("transactions")
      .select("id")
      .eq("commitment_id", row.id)
      .eq("period_key", periodKey)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) pending.push(row);
  }
  return pending;
}

/**
 * Geração automática: cobranças de recorrências cuja data já passou são
 * lançadas sozinhas. Vencimentos de hoje e parcelamentos ficam para o
 * lembrete conversacional (confirmação da pessoa).
 */
export async function syncDueCommitments(supabase: AuthedClient, userId: string) {
  const today = getLocalDateString();
  const rows = await listCommitments(supabase);
  const gerados: string[] = [];
  let changed = false;
  let settings: Awaited<ReturnType<typeof getCashBalanceSettings>> | undefined;

  for (const row of rows) {
    if (row.commitment_type !== "recurring" || !row.auto_generate) continue;
    let cursor: CommitmentRow = row;
    const frequency = (row.frequency ?? "monthly") as Frequency;
    if (row.next_charge_at && row.next_charge_at < today && row.payment_method !== "credit_card") {
      if (settings === undefined) settings = await getCashBalanceSettings(supabase, userId);
      if (settings) {
        const cutoff = localDateAtActivation(settings.activated_at);
        let next = row.next_charge_at;
        while (next < cutoff) next = advanceDate(next, frequency, row.due_day);
        if (next !== row.next_charge_at) {
          const skipped = await applyEvent(supabase, {
            expected: row,
            skipOld: true,
            advance: { next_charge_at: next },
          });
          if (!skipped.ok) throw new Error(skipped.erro);
          changed = true;
          cursor = { ...row, next_charge_at: next };
        }
      }
    }
    let generated = 0;
    while (cursor.next_charge_at && cursor.next_charge_at < today) {
      if (++generated > 24)
        throw new Error("Há mais vencimentos pendentes. Atualize para concluir a sincronização.");
      const result = await chargeCommitment(supabase, userId, cursor, cursor.next_charge_at);
      if (!result.ok) {
        if (/desativad|indispon[ií]vel/i.test(result.erro)) {
          console.warn("[COMMITMENT_SYNC_SKIPPED] inactive_card");
          break;
        }
        throw new Error(result.erro);
      }
      changed = true;
      if (!result.duplicado) gerados.push(cursor.description);
      cursor = {
        ...cursor,
        last_charge_at: cursor.next_charge_at,
        next_charge_at: advanceDate(cursor.next_charge_at, frequency, cursor.due_day),
      };
    }
  }
  return { gerados, total: gerados.length, rows: changed ? await listCommitments(supabase) : rows };
}

/* ------------------------------------------------------------- agregações */

export async function commitmentsSummary(supabase: AuthedClient) {
  const rows = await listCommitments(supabase);
  const recorrencias = rows.filter((r) => r.commitment_type === "recurring");
  const parcelamentos = rows.filter((r) => r.commitment_type === "installment");

  const current = localMonthRange();
  const endOfMonth = current.end;
  const today = getLocalDateString();

  return {
    total_compromissos: rows.length,
    gasto_fixo_mensal: recorrencias
      .filter((r) => r.transaction_kind === "expense")
      .reduce((s, r) => s + monthlyEquivalent(r), 0),
    parcelas_mensais: parcelamentos.reduce((s, r) => s + installmentAmountFor(r), 0),
    comprometimento_mensal_total: rows
      .filter((r) => r.transaction_kind === "expense")
      .reduce((s, r) => s + monthlyEquivalent(r), 0),
    custo_anual_recorrencias: recorrencias.reduce((s, r) => s + yearlyEquivalent(r), 0),
    vencem_este_mes: rows
      .filter(
        (r) => r.next_charge_at && r.next_charge_at >= today && r.next_charge_at <= endOfMonth,
      )
      .map(serializeCommitment),
    recorrencias: recorrencias.map(serializeCommitment),
    parcelamentos: parcelamentos.map(serializeCommitment),
  };
}
