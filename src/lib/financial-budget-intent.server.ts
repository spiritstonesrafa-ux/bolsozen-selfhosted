const CATEGORY_HINT_PATTERN =
  /(?:alimenta|comida|mercado|transporte|moradia|saúde|saude|lazer|educa|assinatura|salário|salario)/i;
import type { AuthedClient } from "@/lib/finance.server";
import { parseNaturalDate, type NaturalDateResult } from "@/lib/date-intent-parser.server";
import { getLocalDateString } from "@/lib/local-date";
import { extractFinancialAmount } from "@/lib/financial-value-parser.server";
import { findFinancialCategoryInText } from "@/lib/financial-validation";
import {
  expenseCategory,
  getBudgetProgress,
  getCategoryBudget,
  getMostCommittedBudget,
  listCategoryBudgets,
  listExceededBudgets,
  setCategoryBudget,
  updateBudgetLimit,
  type BudgetProgress,
} from "@/lib/financial-budget-engine.server";

export type BudgetIntent =
  | "set_budget"
  | "update_budget"
  | "query_budget"
  | "query_budget_limit"
  | "query_budget_remaining"
  | "list_budgets"
  | "query_most_committed_budget"
  | "query_exceeded_budgets"
  | "query_attention_budgets";

export type BudgetIntentResult = {
  handled: true;
  intent: BudgetIntent;
  action: "write" | "query" | "invalid" | "not_found" | "ambiguous" | "error";
  response: string;
  data: { id?: string };
  skipLLM: true;
};

const BUDGET_CONTEXT = /\b(?:orçamentos?|limites?)\b/i;
const VAGUE_PERIOD = /\b(?:um\s+mês\s+desses|mais\s+pra\s+frente|algum\s+mês)\b/i;
const LIST_PATTERN = /\b(?:quais|liste|listar|mostre|mostrar)\b.*\b(?:orçamentos?|limites?)\b/i;
const SIMPLE_QUERY_PATTERN = /\bqual\s+(?:é\s+)?(?:meu|minha)\s+(?:orçamento|limite)\b/i;
const MOST_PATTERN = /\b(?:mais\s+comprometid[oa]|mais\s+usei|mais\s+perto\s+de\s+estourar)\b/i;
const DEFINED_BUDGETS_QUERY_PATTERN = /\bquanto\s+(?:defini|coloquei)(?:\s+de)?\s+orçamentos?\b/i;
const CATEGORY_LIMIT_QUERY_PATTERN =
  /\b(?:qual\s+(?:é\s+)?(?:o\s+)?(?:meu\s+)?(?:orçamento|limite)\s+(?:de|para)|qual\s+limite\s+defini\s+para|quanto\s+(?:defini|coloquei)(?:\s+de\s+orçamento)?\s+para)\b/i;
const EXCEEDED_PATTERN = /\b(?:estourou|estourados?|passei\s+do\s+limite|excedi|excedidos?)\b/i;
const ATTENTION_PATTERN = /\b(?:perto\s+de\s+estourar|atenção)\b/i;
const REMAINING_PATTERN =
  /\b(?:quanto\s+(?:ainda\s+)?(?:posso\s+gastar|resta|sobrou)|quanto\s+falta)\b/i;
const PROGRESS_PATTERN = /\b(?:como\s+está|quanto\s+(?:já\s+)?(?:usei|gastei))\b/i;
const UPDATE_PATTERN =
  /\b(?:passe|passar|mude|mudar|altere|alterar|aumente|aumentar|reduza|reduzir|diminua|diminuir)\b/i;
const SET_PATTERN =
  /\b(?:defina|definir|crie|criar|coloca|coloque|colocar|quero|meu\s+orçamento)\b/i;
const SET_WITH_CATEGORY_PATTERN =
  /\b(?:defina|definir|crie|criar|coloca|coloque|colocar|quero)\b.*\b(?:alimentação|alimentacao|comida|mercado|transporte|moradia|saúde|saude|lazer|educação|educacao|assinaturas?|salário|salario)\b/i;

function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function percentage(value: number): string {
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(value)}%`;
}

function periodLabel(dateIntent: NaturalDateResult): string {
  if (dateIntent.kind === "period") return dateIntent.period.label;
  return "este mês";
}

function periodStart(dateIntent: NaturalDateResult): string | Date {
  if (dateIntent.kind === "period") return dateIntent.period.start;
  if (dateIntent.kind === "point") return dateIntent.date;
  return getLocalDateString();
}

function result(
  intent: BudgetIntent,
  action: BudgetIntentResult["action"],
  response: string,
  id?: string,
): BudgetIntentResult {
  return { handled: true, intent, action, response, data: id ? { id } : {}, skipLLM: true };
}

function invalidCategory(intent: BudgetIntent, category?: string): BudgetIntentResult {
  if (category && /salário/i.test(category)) {
    return result(
      intent,
      "invalid",
      "Salário é uma categoria de receita e não pode ser usada como orçamento de despesa.",
    );
  }
  return result(
    intent,
    "invalid",
    "Não reconheci essa categoria para orçamento. Use Mercado, Transporte, Moradia, Alimentação, Saúde, Lazer, Educação ou Assinaturas.",
  );
}

export function classifyBudgetIntent(text: string): BudgetIntent | null {
  if (
    !BUDGET_CONTEXT.test(text) &&
    !SET_WITH_CATEGORY_PATTERN.test(text) &&
    !CATEGORY_LIMIT_QUERY_PATTERN.test(text) &&
    (!REMAINING_PATTERN.test(text) || !CATEGORY_HINT_PATTERN.test(text))
  )
    return null;
  if (
    LIST_PATTERN.test(text) ||
    SIMPLE_QUERY_PATTERN.test(text) ||
    DEFINED_BUDGETS_QUERY_PATTERN.test(text)
  )
    return "list_budgets";
  if (MOST_PATTERN.test(text)) return "query_most_committed_budget";
  if (EXCEEDED_PATTERN.test(text)) return "query_exceeded_budgets";
  if (ATTENTION_PATTERN.test(text)) return "query_attention_budgets";
  if (REMAINING_PATTERN.test(text)) return "query_budget_remaining";
  if (PROGRESS_PATTERN.test(text)) return "query_budget";
  if (CATEGORY_LIMIT_QUERY_PATTERN.test(text)) return "query_budget_limit";
  if (UPDATE_PATTERN.test(text)) return "update_budget";
  if (SET_PATTERN.test(text)) return "set_budget";
  return null;
}

function missingBudget(intent: BudgetIntent, category: string, label: string): BudgetIntentResult {
  return result(
    intent,
    "not_found",
    `Você ainda não definiu um orçamento para ${category} ${label}.`,
  );
}

function forecast(progress: BudgetProgress) {
  if (progress.scheduled <= 0) return "";
  const end =
    progress.projectedRemaining < 0
      ? "Excesso previsto de " + money(-progress.projectedRemaining)
      : "Disponível após agendamentos " + money(progress.projectedRemaining);
  return " Despesas agendadas de " + money(progress.scheduled) + ". " + end + ".";
}

function progressResponse(progress: BudgetProgress, label: string): string {
  const { budget, spent, percentageUsed, remaining } = progress;
  if (remaining === 0)
    return `Você atingiu o limite de ${money(budget.limitAmount)} para ${budget.category} ${label}.`;
  if (remaining < 0) {
    return `Você excedeu o orçamento de ${budget.category} em ${money(Math.abs(remaining))} ${label}.`;
  }
  return `Seu orçamento de ${budget.category} é de ${money(budget.limitAmount)}. Você já gastou ${money(spent)}, equivalente a ${percentage(percentageUsed)} ${label}.`;
}

export async function routeBudgetIntent({
  text,
  supabase,
  userId,
}: {
  text: string;
  supabase: AuthedClient;
  userId: string;
}): Promise<BudgetIntentResult | null> {
  const intent = classifyBudgetIntent(text);
  if (!intent) return null;
  const dateIntent = parseNaturalDate(text);
  if (dateIntent.kind === "ambiguous" || VAGUE_PERIOD.test(text)) {
    return result(
      intent,
      "ambiguous",
      "Informe um mês claro, como este mês, mês passado ou agosto de 2026.",
    );
  }
  const label = periodLabel(dateIntent);
  const period = periodStart(dateIntent);
  const categoryText = findFinancialCategoryInText(text);
  if (/\bsal[a\u00e1]rio\b/i.test(text)) return invalidCategory(intent, "Sal\u00e1rio");
  const category = categoryText ? expenseCategory(categoryText) : undefined;

  if (intent === "list_budgets") {
    const budgets = await listCategoryBudgets(supabase, userId, period);
    if (!budgets.length)
      return result(intent, "not_found", `Você ainda não definiu nenhum orçamento ${label}.`);
    const rows = await Promise.all(
      budgets.map(async (budget) => {
        const progress = await getBudgetProgress(supabase, userId, budget);
        return `${budget.category} — ${money(progress.spent)} de ${money(budget.limitAmount)} — ${percentage(progress.percentageUsed)}${forecast(progress)}`;
      }),
    );
    return result(intent, "query", `Seus orçamentos ${label}:\n${rows.join("\n")}`);
  }
  if (intent === "query_budget_limit") {
    if (!category) return invalidCategory(intent);
    const budget = await getCategoryBudget(supabase, userId, category, period);
    if (!budget) return missingBudget(intent, category, label);
    return result(
      intent,
      "query",
      `O orçamento de ${budget.category} é ${money(budget.limitAmount)} ${label}.`,
      budget.id,
    );
  }
  if (intent === "query_most_committed_budget") {
    const progress = await getMostCommittedBudget(supabase, userId, period);
    return progress
      ? result(
          intent,
          "query",
          `Seu orçamento mais comprometido é ${progress.budget.category}, com ${percentage(progress.percentageUsed)} utilizado.`,
        )
      : result(intent, "not_found", `Você ainda não definiu orçamentos ${label}.`);
  }

  if (intent === "query_exceeded_budgets" || intent === "query_attention_budgets") {
    if (intent === "query_attention_budgets") {
      const all = await listCategoryBudgets(supabase, userId, period);
      const progress = await Promise.all(
        all.map((budget) => getBudgetProgress(supabase, userId, budget)),
      );
      const attention = progress.filter(
        (item) => item.percentageUsed >= 80 && item.percentageUsed < 100,
      );
      return attention.length
        ? result(
            intent,
            "query",
            `Perto de estourar: ${attention.map((item) => `${item.budget.category} (${percentage(item.percentageUsed)})`).join(", ")}.`,
          )
        : result(intent, "query", `Você não está perto de estourar nenhum orçamento ${label}.`);
    }
    const budgets = await listExceededBudgets(supabase, userId, period);
    return budgets.length
      ? result(
          intent,
          "query",
          `Você excedeu: ${budgets.map((item) => `${item.budget.category} (${percentage(item.percentageUsed)})`).join(", ")}.`,
        )
      : result(intent, "query", `Você não excedeu nenhum orçamento ${label}.`);
  }

  if (!category) return invalidCategory(intent);
  if (intent === "set_budget" || intent === "update_budget") {
    const amount = extractFinancialAmount(text);
    if (!amount || amount <= 0)
      return result(intent, "invalid", "Informe um limite positivo para o orçamento.");
    if (intent === "update_budget") {
      const existing = await getCategoryBudget(supabase, userId, category, period);
      if (!existing) return missingBudget(intent, category, label);
      const updated = await updateBudgetLimit(supabase, userId, existing.id, amount);
      return result(
        intent,
        "write",
        `Atualizei o orçamento de ${updated.category} para ${money(updated.limitAmount)} ${label}.`,
        updated.id,
      );
    }
    const existing = await getCategoryBudget(supabase, userId, category, period);
    const budget = await setCategoryBudget(supabase, userId, {
      category,
      limitAmount: amount,
      period,
    });
    return result(
      intent,
      "write",
      `${existing ? "Atualizei" : "Defini"} um orçamento de ${money(budget.limitAmount)} para ${budget.category} ${label}.`,
      budget.id,
    );
  }

  const budget = await getCategoryBudget(supabase, userId, category, period);
  if (!budget) return missingBudget(intent, category, label);
  const progress = await getBudgetProgress(supabase, userId, budget);
  if (intent === "query_budget_remaining") {
    return result(
      intent,
      "query",
      (progress.remaining === 0
        ? progressResponse(progress, label)
        : progress.remaining < 0
          ? `Você excedeu o orçamento de ${category} em ${money(Math.abs(progress.remaining))} ${label}.`
          : `Restam ${money(progress.remaining)} no orçamento de ${category} ${label} antes dos agendamentos.`) +
        forecast(progress),
      budget.id,
    );
  }
  return result(intent, "query", progressResponse(progress, label) + forecast(progress), budget.id);
}
