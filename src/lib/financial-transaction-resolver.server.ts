import type { AuthedClient } from "@/lib/finance.server";
import type { TransactionRow } from "@/lib/transaction-edit.server";

export type TransactionCandidateFilters = {
  kind?: "expense" | "income";
  category?: string;
  occurredAt?: string;
  amount?: number;
  descriptionTerm?: string;
};

export type TransactionResolution =
  | { kind: "resolved"; row: TransactionRow }
  | { kind: "ambiguous"; rows: TransactionRow[] }
  | { kind: "not_found" };

const SELECT =
  "id, row_version, kind, amount, category, description, occurred_at, parceled, installment_number, installment_total, installment_total_amount, commitment_id";

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function resolveLatestTransaction(
  supabase: AuthedClient,
  kind?: "expense" | "income",
): Promise<TransactionResolution> {
  let query = supabase
    .from("transactions")
    .select(SELECT)
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1);
  if (kind) query = query.eq("kind", kind);
  const { data, error } = await query;
  if (error) throw error;
  const row = (data?.[0] ?? null) as TransactionRow | null;
  return row ? { kind: "resolved", row } : { kind: "not_found" };
}
export async function resolveTransaction(
  supabase: AuthedClient,
  filters: TransactionCandidateFilters,
): Promise<TransactionResolution> {
  let query = supabase
    .from("transactions")
    .select(SELECT)
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(3);

  if (filters.kind) query = query.eq("kind", filters.kind);
  if (filters.category) query = query.eq("category", filters.category);
  if (filters.occurredAt) query = query.eq("occurred_at", filters.occurredAt);
  if (filters.amount !== undefined) query = query.eq("amount", filters.amount);
  if (filters.descriptionTerm?.trim()) {
    query = query.ilike("description", `%${escapeLike(filters.descriptionTerm.trim())}%`);
  }

  const { data, error } = await query;
  if (error) throw error;

  const rows = (data ?? []) as TransactionRow[];
  if (rows.length === 0) return { kind: "not_found" };
  if (rows.length > 1) return { kind: "ambiguous", rows };
  return { kind: "resolved", row: rows[0]! };
}
