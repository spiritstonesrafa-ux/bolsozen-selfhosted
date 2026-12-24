import type { AuthedClient } from "@/lib/finance.server";
import { extractFinancialAmounts } from "@/lib/financial-value-parser.server";
import {
  calculateGoalMetrics,
  completeGoal,
  contributeToGoal,
  findGoalCandidates,
  getClosestGoal,
  listGoals,
  updateGoalTarget,
  withdrawFromGoal,
  type FinancialGoal,
  type GoalOperationResult,
} from "@/lib/financial-goal-engine.server";

export type GoalIntentName =
  | "list_goals"
  | "query_goal_progress"
  | "query_goal_remaining"
  | "contribute_goal"
  | "withdraw_goal"
  | "edit_goal_target"
  | "closest_goal"
  | "complete_goal"
  | "unsupported_goal_deadline";

export type GoalIntentResult = {
  handled: true;
  intent: GoalIntentName;
  action: string;
  response: string;
  data: { goalId?: string };
  skipLLM: true;
};

const GOAL_WORD = /\b(?:meta|metas|objetivo|juntar|juntei|guardar)\b/i;
const LIST_PATTERN =
  /\b(?:quais|liste|listar|mostre|mostrar|tenho)\b.*\bmetas?\b|\bminhas\s+metas?\b/i;
const CLOSEST_PATTERN =
  /\b(?:qual|que)\s+(?:a\s+)?meta\b.*\b(?:perto|proxima|avancada|concluida)\b/i;
const CONTRIBUTE_PATTERN =
  /\b(?:adicione|adicionar|coloque|colocar|guardei)\b.*(?:\bmeta\b|\bpara\b)/i;
const WITHDRAW_PATTERN = /\b(?:retire|retirar|tire|tirar)\b.*(?:\bmeta\b|\bpara\b)/i;
const TARGET_PATTERN = /\b(?:mude|mudar|altere|alterar|troque|trocar)\b.*\b(?:meta|objetivo)\b/i;
const COMPLETE_PATTERN =
  /\b(?:conclua|concluir|marque|finalizei|finalizar)\b.*\b(?:meta|objetivo)\b/i;
const REMAINING_PATTERN = /\bquanto\s+falta\b/i;
const PROGRESS_PATTERN = /\b(?:progresso|quanto\s+ja\s+juntei|quanto\s+tenho|como\s+esta)\b/i;
const DEADLINE_PATTERN =
  /\b(?:ate|em)\s+(?:o\s+)?(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b|\b(?:conseguir|consigo)\s+atingir\b/i;

function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function direct(
  intent: GoalIntentName,
  action: string,
  response: string,
  goalId?: string,
): GoalIntentResult {
  return { handled: true, intent, action, response, data: goalId ? { goalId } : {}, skipLLM: true };
}

function referenceFromText(text: string): string | null {
  const reference = text
    .replace(
      /\b(?:quanto\s+falta|quanto\s+j(?:a|\u00e1)\s+juntei|qual\s+o\s+progresso|como\s+est(?:a|\u00e1))\b/giu,
      " ",
    )
    .replace(
      /\b(?:adicione|adicionar|coloque|colocar|guardei|retire|retirar|tire|tirar|mude|mudar|altere|alterar|troque|trocar|conclua|concluir|marque|finalizei|finalizar)\b/giu,
      " ",
    )
    .replace(
      /\b(?:crie|criar|quero|minha|minhas|meu|meta|metas|objetivo|objetivos|uma|um|na|no|de|do|da|para|pra|o|a|como|est(?:a|\u00e1))\b/giu,
      " ",
    )
    .replace(/(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*|\d+)(?:[.,]\d{1,2})?\s*(?:reais?|rs?)?/gi, " ")
    .replace(/[?!.;,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return reference ? reference.slice(0, 80) : null;
}

function resolutionText(
  reference: string,
  status: "not_found" | "ambiguous",
  goals?: FinancialGoal[],
): string {
  if (status === "not_found") return `Não encontrei uma meta chamada ${reference}.`;
  const names = (goals ?? []).map((goal, index) => `${index + 1}. ${goal.title}`).join("; ");
  return `Encontrei mais de uma meta relacionada a ${reference}: ${names}. Qual delas você quer consultar?`;
}

function operationError(intent: GoalIntentName, result: GoalOperationResult): GoalIntentResult {
  if (result.status === "insufficient") {
    return direct(
      intent,
      "blocked",
      `A meta possui apenas ${money(result.savedAmount)} acumulados, então não é possível retirar esse valor.`,
    );
  }
  if (result.status === "invalid")
    return direct(intent, "validation_error", "O valor informado precisa ser positivo.");
  return direct(intent, "error", "Não consegui atualizar essa meta com segurança.");
}

export async function routeGoalIntent({
  text,
  supabase,
  userId,
  operationId,
}: {
  operationId?: string;
  text: string;
  supabase: AuthedClient;
  userId: string;
}): Promise<GoalIntentResult | null> {
  const folded = fold(text);
  if (!GOAL_WORD.test(folded)) return null;
  if (/\b(?:crie|criar|quero)\b.*\bmeta\b/i.test(folded) && !CONTRIBUTE_PATTERN.test(folded))
    return null;

  const list = LIST_PATTERN.test(folded);
  const closest = CLOSEST_PATTERN.test(folded) || /\bmeta\s+mais\s+avancada\b/i.test(folded);
  const contribute = CONTRIBUTE_PATTERN.test(folded);
  const withdraw = WITHDRAW_PATTERN.test(folded);
  const editTarget = TARGET_PATTERN.test(folded) || /\bmeta\b.*\bagora\s+[eé]\b/i.test(folded);
  const complete = COMPLETE_PATTERN.test(folded);
  const remaining = REMAINING_PATTERN.test(folded);
  const progress =
    PROGRESS_PATTERN.test(folded) || /\bquanto\b.*\b(?:juntei|tenho)\b/i.test(folded);
  const supported =
    list || closest || contribute || withdraw || editTarget || complete || remaining || progress;
  if (!supported && DEADLINE_PATTERN.test(folded)) {
    return direct(
      "unsupported_goal_deadline",
      "unsupported",
      "O BolsoZen ainda não armazena prazo para metas, então não consigo calcular essa projeção com segurança.",
    );
  }
  if (!supported) return null;

  if (list) {
    const result = await listGoals(supabase, userId);
    if (result.status === "error")
      return direct("list_goals", "error", "Não consegui consultar suas metas agora.");
    if (!result.goals.length)
      return direct("list_goals", "query", "Você ainda não possui metas cadastradas.");
    const items = result.goals.map(
      (goal, index) =>
        `${index + 1}. ${goal.title} — ${money(goal.saved_amount)} de ${money(goal.target_amount)}`,
    );
    return direct(
      "list_goals",
      "query",
      `Você tem ${result.goals.length} metas: ${items.join("; ")}.`,
    );
  }

  if (closest) {
    const result = await getClosestGoal(supabase, userId);
    if (result.status === "error")
      return direct("closest_goal", "error", "Não consegui consultar suas metas agora.");
    if (!result.goal || !result.metrics)
      return direct("closest_goal", "query", "Não encontrei uma meta em andamento.");
    return direct(
      "closest_goal",
      "query",
      `Sua meta mais próxima de ser concluída é ${result.goal.title}, com ${result.metrics.progressPercent.toFixed(0)}% do objetivo alcançado.`,
      result.goal.id,
    );
  }

  const reference = referenceFromText(text);
  if (!reference)
    return direct(
      "query_goal_progress",
      "ambiguous",
      "Informe o nome da meta para eu continuar com segurança.",
    );
  const resolution = await findGoalCandidates(supabase, userId, reference);
  if (resolution.status === "not_found")
    return direct("query_goal_progress", "not_found", resolutionText(reference, "not_found"));
  if (resolution.status === "ambiguous")
    return direct(
      "query_goal_progress",
      "ambiguous",
      resolutionText(reference, "ambiguous", resolution.goals),
    );
  if (resolution.status === "error")
    return direct("query_goal_progress", "error", "Não consegui consultar essa meta agora.");
  const goal = resolution.goal;
  const amounts = extractFinancialAmounts(text);
  if ((contribute || withdraw || editTarget) && amounts.length > 1)
    return direct(
      contribute ? "contribute_goal" : withdraw ? "withdraw_goal" : "edit_goal_target",
      "ambiguous",
      "Encontrei mais de um valor. Informe uma única quantia para a meta.",
    );

  if (contribute || withdraw) {
    const amount = amounts[0];
    const result = contribute
      ? await contributeToGoal(supabase, userId, goal.id, amount ?? 0, operationId)
      : await withdrawFromGoal(supabase, userId, goal.id, amount ?? 0, operationId);
    if (result.status !== "ok")
      return operationError(contribute ? "contribute_goal" : "withdraw_goal", result);
    if (result.replayed)
      return direct(
        contribute ? "contribute_goal" : "withdraw_goal",
        "update",
        "Essa operação já foi registrada. Saldo atual da meta: " +
          money(result.goal.saved_amount) +
          ".",
        goal.id,
      );
    const action = contribute ? "Adicionei" : "Retirei";
    return direct(
      contribute ? "contribute_goal" : "withdraw_goal",
      "update",
      `${action} ${money(amount!)} ${contribute ? "à" : "da"} meta ${goal.title}. Agora ela está em ${money(result.goal.saved_amount)} de ${money(result.goal.target_amount)}.`,
      goal.id,
    );
  }

  if (editTarget) {
    const target = amounts.at(-1);
    const result = await updateGoalTarget(supabase, userId, goal.id, target ?? 0);
    if (result.status !== "ok") return operationError("edit_goal_target", result);
    return direct(
      "edit_goal_target",
      "update",
      `Atualizei o objetivo da meta ${goal.title} para ${money(target!)}.`,
      goal.id,
    );
  }

  if (complete) {
    const result = await completeGoal(supabase, userId, goal.id);
    if (result.status === "ok")
      return direct(
        "complete_goal",
        "update",
        `Marquei a meta ${goal.title} como concluída.`,
        goal.id,
      );
    return operationError("complete_goal", result);
  }

  const metrics = calculateGoalMetrics(goal);
  if (remaining) {
    return direct(
      "query_goal_remaining",
      "query",
      metrics.remaining === 0
        ? `Você já atingiu o valor da meta ${goal.title}.`
        : `Faltam ${money(metrics.remaining)} para você atingir a meta ${goal.title}.`,
      goal.id,
    );
  }
  return direct(
    "query_goal_progress",
    "query",
    `Sua meta ${goal.title} está ${metrics.progressPercent.toFixed(0)}% concluída: ${money(goal.saved_amount)} de ${money(goal.target_amount)}.`,
    goal.id,
  );
}
