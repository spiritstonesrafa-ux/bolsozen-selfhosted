import type { AuthedClient } from "@/lib/finance.server";
import type { FinancialGoal } from "@/lib/financial-goal-engine.server";
import type { CommitmentRow } from "@/lib/commitments.server";

export type DeleteOperation =
  { status: "ok"; id: string } | { status: "not_found" } | { status: "error"; message: string };

export async function deleteTransaction(supabase: AuthedClient, id: string, version: string) {
  return supabase
    .from("transactions")
    .delete()
    .eq("id", id)
    .eq("row_version", version)
    .select("id, kind, category, amount")
    .maybeSingle();
}

export async function cancelRecurring(
  supabase: AuthedClient,
  row: CommitmentRow,
): Promise<DeleteOperation> {
  const { data, error } = await supabase
    .from("commitments")
    .update({ active: false, auto_generate: false })
    .eq("id", row.id)
    .eq("commitment_type", "recurring")
    .select("id")
    .maybeSingle();
  if (error) return { status: "error", message: error.message };
  return data?.id ? { status: "ok", id: String(data.id) } : { status: "not_found" };
}

export async function deleteGoal(
  supabase: AuthedClient,
  goal: FinancialGoal,
): Promise<DeleteOperation> {
  const { data, error } = await supabase
    .from("goals")
    .delete()
    .eq("id", goal.id)
    .eq("user_id", goal.user_id)
    .select("id")
    .maybeSingle();
  if (error) return { status: "error", message: error.message };
  return data?.id ? { status: "ok", id: String(data.id) } : { status: "not_found" };
}
