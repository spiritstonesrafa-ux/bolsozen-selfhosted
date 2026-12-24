import type { AuthedClient } from "@/lib/finance.server";
import { getLocalDateString, localMonthRange } from "@/lib/local-date";
import {
  parseNaturalDate,
  type NaturalDateResult,
  type NaturalDatePeriod,
} from "@/lib/date-intent-parser.server";
import {
  getMonthlyClose,
  type AnalyticsPeriod,
  type MonthlyClose,
} from "@/lib/financial-analytics-engine.server";

export type FinancialAnalyticsIntent =
  | "monthly_close"
  | "monthly_comparison"
  | "expense_comparison"
  | "income_comparison"
  | "balance_comparison"
  | "top_expense_categories"
  | "average_daily_expense"
  | "transaction_count";

export type FinancialAnalyticsResult = {
  handled: true;
  intent: FinancialAnalyticsIntent;
  action: "query";
  response: string;
  data: Record<string, never>;
  skipLLM: true;
};

export type AnalyticsClassification = {
  intent: FinancialAnalyticsIntent;
  limit?: number;
} | null;

function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function isVaguePeriod(text: string): boolean {
  return /\b(um\s+mes\s+desses|algum\s+mes|mais\s+pra\s+frente|num\s+mes\s+ai)\b/i.test(fold(text));
}

function isComparison(text: string): boolean {
  const normalized = fold(text);
  return /\b(compare|comparar|relacao|relacao|aumentaram|aumentou|mudaram|mudou|mais\s+este\s+mes|melhorou)\b/.test(
    normalized,
  );
}

export function classifyAnalyticsIntent(text: string): AnalyticsClassification {
  const normalized = fold(text);
  if (isVaguePeriod(text)) return null;
  if (
    /\b(quanto|qual)\b.*\b(media|medio|dia|diaria|diario)\b|\bgastando\s+por\s+dia\b/.test(
      normalized,
    )
  ) {
    return { intent: "average_daily_expense" };
  }
  if (/\b(quantos|quantas)\b.*\b(lancamentos|movimentacoes|movimentos)\b/.test(normalized)) {
    return { intent: "transaction_count" };
  }
  if (
    /\b(3|tres|5|cinco|maiores?)\b.*\bcategorias?\b/.test(normalized) ||
    /\b(onde|categorias?)\b.*\b(dinheiro|gastei|pesou|consumiram)\b/.test(normalized)
  ) {
    const requested = normalized.match(/\b(\d+)\b/);
    return {
      intent: "top_expense_categories",
      limit: Math.min(10, Math.max(1, Number(requested?.[1] ?? 3))),
    };
  }
  if (isComparison(text)) {
    if (/\b(receita|receitas|recebi|entrou|renda)\b/.test(normalized)) {
      return { intent: "income_comparison" };
    }
    if (/\b(saldo|sobrou)\b/.test(normalized)) return { intent: "balance_comparison" };
    if (/\b(despesa|despesas|gasto|gastos|saiu)\b/.test(normalized)) {
      return { intent: "expense_comparison" };
    }
    return { intent: "monthly_comparison" };
  }
  if (
    /\b(como\s+foi|como\s+estao|resumo|fechamento|feche|situacao)\b/.test(normalized) &&
    /\b(mes|financas|financeiro|julho|agosto|setembro|outubro|novembro|dezembro|janeiro|fevereiro|marco|abril|maio|junho)\b/.test(
      normalized,
    )
  ) {
    return { intent: "monthly_close" };
  }
  return null;
}

function currentPeriod(): NaturalDatePeriod {
  return { ...localMonthRange(), label: "este mês" };
}

function periodFor(
  text: string,
  date: NaturalDateResult,
): NaturalDatePeriod | { future: true; label: string } {
  if (date.kind === "ambiguous") return { future: true, label: "período informado" };
  if (date.kind === "period") {
    if (date.period.start > getLocalDateString()) return { future: true, label: date.period.label };
    return date.period;
  }
  if (date.kind === "point") return { start: date.date, end: date.date, label: date.expression };
  if (
    /\b(mes|mês|julho|agosto|setembro|outubro|novembro|dezembro|janeiro|fevereiro|marco|março|abril|maio|junho)\b/i.test(
      text,
    )
  ) {
    return currentPeriod();
  }
  return currentPeriod();
}

function periodForClassification(
  text: string,
  classification: AnalyticsClassification,
): NaturalDatePeriod | { future: true; label: string } {
  const parsed = periodFor(text, parseNaturalDate(text));
  if (
    classification &&
    classification.intent.endsWith("_comparison") &&
    /\b(m[eê]s passado|m[eê]s atual|este m[eê]s)\b/i.test(text) &&
    !/\b(janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+de\s+\d{4}\b/i.test(
      text,
    )
  ) {
    return currentPeriod();
  }
  return parsed;
}

function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

function percent(value: number): string {
  return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 }).format(value) + "%";
}

function periodLabel(period: AnalyticsPeriod, partial: boolean): string {
  const label = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(
    new Date(`${period.start}T12:00:00`),
  );
  return partial ? `${label} até agora` : label;
}

function resultLine(close: MonthlyClose): string {
  const balance = close.summary.balance;
  const balanceText =
    balance < 0 ? `Saldo negativo de ${money(Math.abs(balance))}.` : `Saldo: ${money(balance)}.`;
  const savings =
    close.summary.savingsRate === null
      ? "Não foi possível calcular a taxa de economia porque não há receita registrada no período."
      : `Taxa de economia: ${percent(close.summary.savingsRate)}.`;
  return [
    `Resumo de ${periodLabel(close.period, close.isPartialPeriod)}:`,
    `Receitas: ${money(close.summary.incomeTotal)}.`,
    `Despesas: ${money(close.summary.expenseTotal)}.`,
    balanceText,
    savings,
    `Você registrou ${close.summary.transactionCount} movimentações${close.isPartialPeriod ? " até agora" : ""}.`,
  ].join(" ");
}

function comparisonLine(close: MonthlyClose, intent: FinancialAnalyticsIntent): string {
  const partial = close.comparison.currentIsPartial
    ? ` Comparação parcial com o mês anterior até o dia ${Number(close.previousThrough.slice(-2))}.`
    : "";
  if (intent === "monthly_comparison") {
    const lines = [
      `Receitas: ${money(close.comparison.income.previous)} → ${money(close.comparison.income.current)} (${changeText(close.comparison.income)}).`,
      `Despesas: ${money(close.comparison.expenses.previous)} → ${money(close.comparison.expenses.current)} (${changeText(close.comparison.expenses)}).`,
      `Saldo: ${money(close.comparison.balance.previous)} → ${money(close.comparison.balance.current)} (${changeText(close.comparison.balance)}).`,
    ];
    return `Comparação entre o mês anterior e o período atual: ${lines.join(" ")}${partial}`;
  }
  const metric =
    intent === "income_comparison"
      ? close.comparison.income
      : intent === "balance_comparison"
        ? close.comparison.balance
        : close.comparison.expenses;
  const label =
    intent === "income_comparison"
      ? "receitas"
      : intent === "balance_comparison"
        ? "saldo"
        : "despesas";
  return `${label[0]!.toUpperCase() + label.slice(1)} de ${money(metric.previous)} no mês anterior e ${money(metric.current)} no período atual, com ${changeText(metric)}.${partial}`;
}

function changeText(metric: MonthlyClose["comparison"]["income"]): string {
  if (metric.absoluteChange === 0) return "sem alteração";
  if (metric.previous * metric.current < 0)
    return (
      (metric.current > 0 ? "saída do déficit" : "entrada em déficit") +
      " com diferença de " +
      money(Math.abs(metric.absoluteChange))
    );
  if (metric.previous < 0 && metric.percentageChange !== null)
    return (
      (metric.absoluteChange > 0 ? "redução" : "aumento") +
      " do déficit em " +
      money(Math.abs(metric.absoluteChange)) +
      " (" +
      percent(Math.abs(metric.percentageChange)) +
      ")"
    );
  return metric.percentageChange === null
    ? `diferença de ${money(Math.abs(metric.absoluteChange))}, sem percentual calculável porque o mês anterior não tinha valor registrado`
    : `${metric.absoluteChange >= 0 ? "aumento" : "redução"} de ${money(Math.abs(metric.absoluteChange))} (${percent(Math.abs(metric.percentageChange))})`;
}
export function formatAnalyticsResponse(
  close: MonthlyClose,
  classification: Exclude<AnalyticsClassification, null>,
): string {
  if (classification.intent === "monthly_close") {
    const top = close.expenses.topCategories[0];
    const details = top ? ` Maior categoria: ${top.category} — ${money(top.amount)}.` : "";
    const budgets = close.budgets.totalBudgets
      ? ` Orçamentos: ${close.budgets.normalCount} normais, ${close.budgets.attentionCount} em atenção, ${close.budgets.reachedCount} no limite e ${close.budgets.exceededCount} excedidos.`
      : "";
    const recurring = close.recurring.activeRecurringCount
      ? ` Recorrências ativas: ${close.recurring.activeRecurringCount}, equivalente mensal de ${money(close.recurring.monthlyRecurringEquivalent)}.`
      : "";
    return resultLine(close) + details + budgets + recurring;
  }
  if (
    [
      "monthly_comparison",
      "expense_comparison",
      "income_comparison",
      "balance_comparison",
    ].includes(classification.intent)
  ) {
    return comparisonLine(close, classification.intent);
  }
  if (classification.intent === "top_expense_categories") {
    const items = close.expenses.topCategories.slice(0, classification.limit ?? 3);
    return items.length
      ? `As maiores categorias de gastos em ${periodLabel(close.period, close.isPartialPeriod)} são: ${items.map((item, index) => `${index + 1}. ${item.category} — ${money(item.amount)}`).join("; ")}.`
      : `Não encontrei movimentações de despesa em ${periodLabel(close.period, close.isPartialPeriod)}.`;
  }
  if (classification.intent === "average_daily_expense") {
    return close.expenses.averageDailyExpense === null
      ? "Não é possível calcular a média diária para um período futuro."
      : `Sua média diária de despesas em ${periodLabel(close.period, close.isPartialPeriod)} é de ${money(close.expenses.averageDailyExpense)}.`;
  }
  return `Você registrou ${close.summary.transactionCount} movimentações${close.isPartialPeriod ? " até agora" : ""} em ${periodLabel(close.period, close.isPartialPeriod)}.`;
}

export async function routeAnalyticsIntent({
  text,
  supabase,
  userId,
}: {
  text: string;
  supabase: AuthedClient;
  userId: string;
}): Promise<FinancialAnalyticsResult | null> {
  const classification = classifyAnalyticsIntent(text);
  if (!classification) return null;
  const dateIntent = parseNaturalDate(text);
  if (dateIntent.kind === "ambiguous") {
    return {
      handled: true,
      intent: classification.intent,
      action: "query",
      response:
        "Não consegui identificar o período com segurança. Informe um mês claro, como julho de 2026.",
      data: {},
      skipLLM: true,
    };
  }
  const period = periodForClassification(text, classification);
  if ("future" in period) {
    return {
      handled: true,
      intent: classification.intent,
      action: "query",
      response: `Ainda não existe fechamento para ${period.label}, pois esse período é futuro.`,
      data: {},
      skipLLM: true,
    };
  }
  const close = await getMonthlyClose(supabase, userId, period, {
    topCategoryLimit: classification.limit ?? 3,
  });
  if (close.summary.transactionCount === 0 && classification.intent !== "monthly_comparison") {
    return {
      handled: true,
      intent: classification.intent,
      action: "query",
      response: `Não encontrei movimentações registradas em ${periodLabel(close.period, close.isPartialPeriod)}.`,
      data: {},
      skipLLM: true,
    };
  }
  return {
    handled: true,
    intent: classification.intent,
    action: "query",
    response: formatAnalyticsResponse(close, classification),
    data: {},
    skipLLM: true,
  };
}
