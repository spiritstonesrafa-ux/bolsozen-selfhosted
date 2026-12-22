import { readAllById } from "./read-pages.server";
import type { AuthedClient } from "@/lib/finance.server";

export type FinancialGoal = {
  id: string;
  user_id: string;
  title: string;
  target_amount: number;
  saved_amount: number;
  completed: boolean;
  created_at: string;
};

export type GoalMetrics = {
  remaining: number;
  progressPercent: number;
};

export type GoalOperationResult =
  | { status: "ok"; goal: FinancialGoal; metrics: GoalMetrics; replayed?: boolean }
  | { status: "not_found" }
  | { status: "invalid"; reason: string }
  | { status: "insufficient"; savedAmount: number }
  | { status: "error"; error: string };

export type GoalResolution =
  | { status: "resolved"; goal: FinancialGoal }
  | { status: "not_found" }
  | { status: "ambiguous"; goals: FinancialGoal[] }
  | { status: "error"; error: string };

const GOAL_COLUMNS = "id, user_id, title, target_amount, saved_amount, completed, created_at";

function toGoal(row: Record<string, unknown>): FinancialGoal {
  return {
    id: String(row["id"]),
    user_id: String(row["user_id"]),
    title: String(row["title"]),
    target_amount: Number(row["target_amount"]),
    saved_amount: Number(row["saved_amount"]),
    completed: Boolean(row["completed"]),
    created_at: String(row["created_at"]),
  };
}

function validPositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export function calculateGoalMetrics(
  goal: Pick<FinancialGoal, "target_amount" | "saved_amount">,
): GoalMetrics {
  const target = Number(goal.target_amount);
  const saved = Math.max(0, Number(goal.saved_amount));
  return {
    remaining: Math.max(target - saved, 0),
    progressPercent: target > 0 ? Math.max(0, (saved / target) * 100) : 0,
  };
}

export function compareGoalsByProgress(a: FinancialGoal, b: FinancialGoal): number {
  const progressDifference =
    calculateGoalMetrics(b).progressPercent - calculateGoalMetrics(a).progressPercent;
  if (progressDifference !== 0) return progressDifference;
  const createdDifference = a.created_at.localeCompare(b.created_at);
  return createdDifference !== 0 ? createdDifference : a.title.localeCompare(b.title, "pt-BR");
}

export async function listGoals(
  supabase: AuthedClient,
  userId: string,
): Promise<{ status: "ok"; goals: FinancialGoal[] } | { status: "error"; error: string }> {
  try {
    const rows = await readAllById((after) => {
      const q = supabase
        .from("goals")
        .select(GOAL_COLUMNS, { count: "exact" })
        .eq("user_id", userId)
        .order("id")
        .limit(1000);
      return after ? q.gt("id", after) : q;
    });
    const goals = rows
      .map(toGoal)
      .sort(
        (a, b) =>
          Number(a.completed) - Number(b.completed) || a.created_at.localeCompare(b.created_at),
      );
    return { status: "ok", goals };
  } catch (e) {
    return { status: "error", error: e instanceof Error ? e.message : "Falha ao consultar metas." };
  }
}

function normalizeReference(reference: string): string {
  return reference
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/\b(?:meta|objetivo|minha|minhas|meu|minhas|de|da|do|para|pra)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function findGoalCandidates(
  supabase: AuthedClient,
  userId: string,
  reference: string,
): Promise<GoalResolution> {
  const listed = await listGoals(supabase, userId);
  if (listed.status === "error") return listed;
  const term = normalizeReference(reference);
  if (!term) return { status: "not_found" };
  const exact = listed.goals.filter((goal) => normalizeReference(goal.title) === term);
  const candidates = exact.length
    ? exact
    : listed.goals.filter((goal) => normalizeReference(goal.title).includes(term));
  if (candidates.length === 0) return { status: "not_found" };
  if (candidates.length > 1) return { status: "ambiguous", goals: candidates.slice(0, 5) };
  return { status: "resolved", goal: candidates[0]! };
}

export function getGoalProgress(goal: FinancialGoal): GoalMetrics {
  return calculateGoalMetrics(goal);
}

export async function getClosestGoal(
  supabase: AuthedClient,
  userId: string,
): Promise<
  { status: "ok"; goal?: FinancialGoal; metrics?: GoalMetrics } | { status: "error"; error: string }
> {
  const listed = await listGoals(supabase, userId);
  if (listed.status === "error") return listed;
  const active = listed.goals.filter((goal) => !goal.completed && goal.target_amount > 0);
  const goal = [...active].sort(compareGoalsByProgress)[0];
  return goal ? { status: "ok", goal, metrics: calculateGoalMetrics(goal) } : { status: "ok" };
}

async function getGoalById(
  supabase: AuthedClient,
  userId: string,
  id: string,
): Promise<FinancialGoal | null> {
  const { data, error } = await supabase
    .from("goals")
    .select(GOAL_COLUMNS)
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return toGoal(data as Record<string, unknown>);
}

async function persistGoal(
  supabase: AuthedClient,
  userId: string,
  goalId: string,
  patch: Partial<Pick<FinancialGoal, "title" | "target_amount" | "completed">>,
): Promise<GoalOperationResult> {
  const { data, error } = await supabase
    .from("goals")
    .update(patch)
    .eq("id", goalId)
    .eq("user_id", userId)
    .select(GOAL_COLUMNS)
    .maybeSingle();
  if (error || !data) return { status: "error", error: error?.message ?? "Meta não encontrada." };
  const goal = toGoal(data as Record<string, unknown>);
  return { status: "ok", goal, metrics: calculateGoalMetrics(goal) };
}

export async function adjustGoalBalance(
  supabase: AuthedClient,
  userId: string,
  goalId: string,
  delta: number,
  operationId: string,
): Promise<GoalOperationResult> {
  const { data, error } = await supabase.rpc("adjust_goal_balance", {
    p_goal: goalId,
    p_delta: delta,
    p_operation: operationId,
  });
  if (error || !data || Array.isArray(data) || typeof data !== "object")
    return { status: "error", error: error?.message ?? "Resposta inválida." };
  if (data["status"] === "not_found") return { status: "not_found" };
  if (data["status"] === "insufficient")
    return { status: "insufficient", savedAmount: Number(data["savedAmount"]) };
  const raw = data["goal"];
  if (
    data["status"] !== "ok" ||
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    raw["user_id"] !== userId ||
    raw["id"] !== goalId
  )
    return { status: "error", error: "Meta inválida." };
  const goal = toGoal(raw);
  return {
    status: "ok",
    goal,
    metrics: calculateGoalMetrics(goal),
    replayed: data["replayed"] === true,
  };
}

export async function contributeToGoal(
  supabase: AuthedClient,
  userId: string,
  goalId: string,
  amount: number,
  operationId: string = crypto.randomUUID(),
): Promise<GoalOperationResult> {
  if (!validPositive(amount)) return { status: "invalid", reason: "contribution_must_be_positive" };
  return adjustGoalBalance(supabase, userId, goalId, amount, operationId);
}

export async function withdrawFromGoal(
  supabase: AuthedClient,
  userId: string,
  goalId: string,
  amount: number,
  operationId: string = crypto.randomUUID(),
): Promise<GoalOperationResult> {
  if (!validPositive(amount)) return { status: "invalid", reason: "withdraw_must_be_positive" };
  return adjustGoalBalance(supabase, userId, goalId, -amount, operationId);
}

export async function updateGoalTarget(
  supabase: AuthedClient,
  userId: string,
  goalId: string,
  targetAmount: number,
): Promise<GoalOperationResult> {
  if (!validPositive(targetAmount)) return { status: "invalid", reason: "target_must_be_positive" };
  const goal = await getGoalById(supabase, userId, goalId);
  if (!goal) return { status: "not_found" };
  return persistGoal(supabase, userId, goal.id, { target_amount: targetAmount });
}

export async function completeGoal(
  supabase: AuthedClient,
  userId: string,
  goalId: string,
): Promise<GoalOperationResult> {
  const goal = await getGoalById(supabase, userId, goalId);
  if (!goal) return { status: "not_found" };
  return persistGoal(supabase, userId, goal.id, { completed: true });
}
