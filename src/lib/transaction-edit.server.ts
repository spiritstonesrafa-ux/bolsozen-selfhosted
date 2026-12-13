import { z } from "zod";
import type { AuthedClient } from "@/lib/finance.server";
import { monthRange } from "@/lib/finance.server";
import {
  financialCategorySchema,
  financialDateSchema,
  positiveAmountSchema,
} from "@/lib/financial-validation";
import type { PaymentMethod } from "@/lib/payment-methods";
import { validateTransactionPayment } from "@/lib/transaction-payment.server";
import { resolveBillingSnapshot } from "@/lib/billing-snapshot.server";
import { assertPostCutoverCashMovement } from "@/lib/cash-balance.server";
import { sanitizePostgrestSearchTerm } from "@/lib/postgrest-search.server";

/**
 * Intent Editing — mecanismo genérico de edição de lançamentos.
 * Para suportar novos campos (data, forma de pagamento, observação, parcelas,
 * conta, cartão) basta adicionar a chave em `transactionPatchSchema` e a coluna
 * correspondente em `EDITABLE_COLUMNS`.
 */
export const transactionPatchSchema = z.object({
  amount: positiveAmountSchema.optional(),
  category: financialCategorySchema.optional(),
  description: z.string().min(1).optional(),
  occurred_at: financialDateSchema,
  kind: z.enum(["income", "expense"]).optional(),
  parceled: z.boolean().optional(),
  installment_number: z.number().int().positive().optional(),
  installment_total: z.number().int().min(2).optional(),
  installment_total_amount: positiveAmountSchema.optional(),
  payment_method: z.enum(["pix", "cash", "debit_card", "credit_card"]).nullable().optional(),
  card_id: z.string().uuid().nullable().optional(),
});

export type TransactionPatch = z.infer<typeof transactionPatchSchema>;

export const INSTALLMENT_AMOUNT_EDIT_UNSUPPORTED =
  "Não é possível alterar isoladamente o valor de uma parcela materializada.";

export const EDITABLE_COLUMNS = [
  "amount",
  "category",
  "description",
  "occurred_at",
  "kind",
  "parceled",
  "installment_number",
  "installment_total",
  "installment_total_amount",
] as const;

export type TransactionRow = {
  id: string;
  kind: string;
  amount: number | string;
  category: string;
  description: string;
  occurred_at: string;
  parceled?: boolean | null;
  installment_number?: number | null;
  installment_total?: number | null;
  installment_total_amount?: number | string | null;
  payment_method?: PaymentMethod | null;
  card_id?: string | null;
  billing_closing_date?: string | null;
  billing_due_date?: string | null;
  commitment_id?: string | null;
};

const SELECT =
  "id, kind, amount, category, description, occurred_at, parceled, installment_number, installment_total, installment_total_amount, payment_method, card_id, commitment_id, billing_closing_date, billing_due_date";

export async function listRecentTransactions(
  supabase: AuthedClient,
  limit = 15,
): Promise<TransactionRow[]> {
  const { data } = await supabase
    .from("transactions")
    .select(SELECT)
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data ?? []) as unknown as TransactionRow[];
}

export async function findMaterializedTransactionForCommitment(
  supabase: AuthedClient,
  commitmentId: string,
): Promise<{ ok: true; row: TransactionRow | null } | { ok: false; erro: string }> {
  const { data, error } = await supabase
    .from("transactions")
    .select(SELECT)
    .eq("commitment_id", commitmentId)
    .order("installment_number", { ascending: true })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) return { ok: false, erro: error.message };
  return { ok: true, row: data ? (data as unknown as TransactionRow) : null };
}

export async function searchTransactions(
  supabase: AuthedClient,
  term: string,
  limit = 10,
): Promise<TransactionRow[]> {
  let query = supabase
    .from("transactions")
    .select(SELECT)
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit);

  const cleaned = sanitizePostgrestSearchTerm(term);
  if (cleaned) {
    const like = `%${cleaned}%`;
    query = query.or(`description.ilike.${like},category.ilike.${like}`);
  }

  const { data } = await query;
  return (data ?? []) as unknown as TransactionRow[];
}

export async function applyTransactionPatch(
  supabase: AuthedClient,
  userId: string,
  id: string,
  patch: TransactionPatch,
): Promise<
  | { ok: false; erro: string }
  | { ok: true; antes: TransactionRow; depois: TransactionRow; alterados: string[] }
> {
  const { data: before, error: readError } = await supabase
    .from("transactions")
    .select(SELECT)
    .eq("id", id)
    .maybeSingle();

  if (readError) return { ok: false, erro: readError.message };
  if (!before) return { ok: false, erro: "Lançamento não encontrado" };

  const current = before as unknown as TransactionRow;
  if (
    patch.amount !== undefined &&
    Number(current.amount) !== patch.amount &&
    current.commitment_id &&
    current.parceled === true &&
    current.installment_total
  ) {
    return { ok: false, erro: INSTALLMENT_AMOUNT_EDIT_UNSUPPORTED };
  }
  const nextTotal = patch.installment_total ?? current.installment_total ?? null;
  const nextCurrent = patch.installment_number ?? current.installment_number ?? 1;
  const isParceled = patch.parceled ?? current.parceled ?? nextTotal !== null;
  if (
    isParceled &&
    (nextTotal === null || nextTotal < 2 || nextCurrent < 1 || nextCurrent > nextTotal)
  ) {
    return { ok: false, erro: "Parcelamento invalido: confira total e parcela atual" };
  }
  const changes: Record<string, string | number | boolean | null> = {};
  for (const column of EDITABLE_COLUMNS) {
    const next = patch[column];
    if (next === undefined) continue;
    const previous = column === "amount" ? Number(current.amount) : current[column];
    if (previous === next) continue;
    changes[column] = next;
  }

  let nextPaymentMethod = current.payment_method ?? null;
  let nextCardId = current.card_id ?? null;
  let paymentChanged = false;
  if (
    patch.payment_method !== undefined ||
    patch.card_id !== undefined ||
    patch.kind !== undefined
  ) {
    const selection = await validateTransactionPayment(supabase, userId, {
      kind: (patch.kind ?? current.kind) as "income" | "expense",
      paymentMethod:
        patch.payment_method !== undefined
          ? patch.payment_method
          : (current.payment_method ?? null),
      cardId:
        patch.payment_method !== undefined && patch.payment_method !== "credit_card"
          ? null
          : patch.card_id !== undefined
            ? patch.card_id
            : (current.card_id ?? null),
    });
    changes["payment_method"] = selection.paymentMethod as string | null;
    changes["card_id"] = selection.cardId as string | null;
    nextPaymentMethod = selection.paymentMethod ?? null;
    nextCardId = selection.cardId ?? null;
    paymentChanged = true;
  }

  const nextOccurredAt = patch.occurred_at ?? current.occurred_at;
  const billingChanged =
    paymentChanged || patch.occurred_at !== undefined || patch.kind !== undefined;
  if (billingChanged) {
    const billing = await resolveBillingSnapshot(
      supabase,
      userId,
      {
        kind: patch.kind ?? current.kind,
        paymentMethod: nextPaymentMethod,
        cardId: nextCardId,
        occurredAt: nextOccurredAt,
      },
      { requireActive: false },
    );
    changes["billing_closing_date"] = billing.billing_closing_date;
    changes["billing_due_date"] = billing.billing_due_date;
  }

  try {
    await assertPostCutoverCashMovement(supabase, userId, {
      kind: (patch.kind ?? current.kind) as "income" | "expense",
      amount: patch.amount ?? Number(current.amount),
      paymentMethod: nextPaymentMethod,
      occurredAt: nextOccurredAt,
    });
  } catch (error) {
    return {
      ok: false,
      erro:
        error instanceof Error
          ? error.message
          : "Movimentação anterior ao acompanhamento de caixa.",
    };
  }

  if (Object.keys(changes).length === 0) {
    return { ok: true, antes: current, depois: current, alterados: [] };
  }

  const { data: after, error } = await supabase
    .from("transactions")
    .update(changes as never)
    .eq("id", id)
    .select(SELECT)
    .maybeSingle();

  if (error) return { ok: false, erro: error.message };

  return {
    ok: true,
    antes: current,
    depois: (after ?? current) as unknown as TransactionRow,
    alterados: Object.keys(changes),
  };
}

export async function monthTotals(supabase: AuthedClient) {
  const range = monthRange();
  const { data } = await supabase
    .from("transactions")
    .select("kind, amount, category")
    .gte("occurred_at", range.start)
    .lte("occurred_at", range.end);

  const rows = data ?? [];
  const income = rows.filter((r) => r.kind === "income").reduce((s, r) => s + Number(r.amount), 0);
  const expense = rows
    .filter((r) => r.kind === "expense")
    .reduce((s, r) => s + Number(r.amount), 0);

  const byCategory = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== "expense") continue;
    byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + Number(row.amount));
  }

  return { income, expense, balance: income - expense, byCategory };
}

export function installmentLabel(row: TransactionRow): string {
  if (!row.parceled || !row.installment_total) return "";
  return ` [parcela ${row.installment_number ?? 1}/${row.installment_total}${
    row.installment_total_amount ? `, total ${Number(row.installment_total_amount).toFixed(2)}` : ""
  }]`;
}

export function describeTransaction(row: TransactionRow): string {
  return `${row.description || row.category} — ${Number(row.amount).toFixed(2)} (${row.category}, ${
    row.occurred_at
  }, id ${row.id})${installmentLabel(row)}`;
}

/** Lista as compras parceladas para consultas do tipo "quantas parcelas faltam". */
export async function listInstallments(supabase: AuthedClient, term?: string) {
  let query = supabase
    .from("transactions")
    .select(SELECT)
    .eq("parceled", true)
    .order("occurred_at", { ascending: false })
    .limit(50);

  const cleaned = sanitizePostgrestSearchTerm(term ?? "");
  if (cleaned) {
    const like = `%${cleaned}%`;
    query = query.or(`description.ilike.${like},category.ilike.${like}`);
  }

  const { data } = await query;
  const rows = (data ?? []) as unknown as TransactionRow[];

  return rows.map((row) => {
    const total = row.installment_total ?? 0;
    const current = row.installment_number ?? 1;
    const amount = Number(row.amount);
    return {
      id: row.id,
      descricao: row.description || row.category,
      categoria: row.category,
      valor_parcela: amount,
      parcela_atual: current,
      total_parcelas: total,
      parcelas_restantes: Math.max(0, total - current),
      valor_restante: Math.max(0, total - current) * amount,
      valor_total: row.installment_total_amount
        ? Number(row.installment_total_amount)
        : total * amount,
      data: row.occurred_at,
    };
  });
}
