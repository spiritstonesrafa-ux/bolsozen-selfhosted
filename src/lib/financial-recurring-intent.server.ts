import type { AuthedClient } from "@/lib/finance.server";
import { extractFinancialAmount } from "@/lib/financial-value-parser.server";
import { positiveAmountSchema } from "@/lib/financial-validation";
import {
  listRecurring,
  mostExpensiveRecurring,
  pauseRecurring,
  recurringAnnualTotal,
  recurringDisplay,
  recurringMonthlyEquivalent,
  recurringMonthlyTotal,
  recurringNextDate,
  resolveRecurring,
  resumeRecurring,
  updateRecurringAmount,
  updateRecurringDay,
  type RecurringResolution,
} from "@/lib/financial-recurring-engine.server";

export type RecurringIntentName =
  | "list_recurring"
  | "edit_recurring_amount"
  | "edit_recurring_day"
  | "pause_recurring"
  | "resume_recurring"
  | "query_recurring_monthly_total"
  | "query_recurring_annual_total"
  | "query_most_expensive_recurring"
  | "query_next_recurring_due";
export type RecurringIntentResult = {
  handled: true;
  intent: RecurringIntentName;
  action: string;
  response: string;
  data: { commitmentId?: string };
  skipLLM: true;
};
const TRANSACTION_HINT =
  /\b(?:corrig[ei]?|compra|lancamento|ontem|hoje|transacao|recebi|gastei|paguei|comprei|entrou|ganhei|caiu)\b/i;
const AMOUNT_EDIT =
  /\b(?:mude|muda|altere|altera|troque|troca)\b.*?\b(?:para|pra)\b|\b(?:agora\s+)?cust[ao]\b/i;
const DAY_EDIT = /\b(?:dia|vence|vencimento)\s+(?:o\s+)?(?:dia\s+)?(\d{1,2})\b/i;
const PAUSE = /\b(?:pause|pausa|pausar|suspend[ae]|suspender)\b/i;
const RESUME = /\b(?:reativ[ae]|reativar|retome|retomar|volte\s+a\s+cobrar|voltar\s+a\s+cobrar)\b/i;
const MONTHLY = /\b(?:quanto|qual)\b.*\bmes\b.*\brecorr/i;
const ANNUAL = /\b(?:quanto|qual)\b.*\bano\b.*\brecorr/i;
const EXPENSIVE =
  /\b(?:qual|que)\b.*\b(?:mais car[oa]|maior gasto|custa mais)\b.*\b(?:recorr|assinatura|fix)/i;
const NEXT_DUE = /\b(?:quando vence|proxima cobranca|proximo vencimento)\b/i;
const LIST =
  /\b(?:quais|liste|listar|mostre|mostrar|tenho)\b.*\b(?:recorr|assinatura|conta|despesa fixa)/i;
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}
function direct(
  intent: RecurringIntentName,
  action: string,
  response: string,
  commitmentId?: string,
): RecurringIntentResult {
  return {
    handled: true,
    intent,
    action,
    response,
    data: commitmentId ? { commitmentId } : {},
    skipLLM: true,
  };
}
function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}
function amount(text: string): number | null {
  const parsed = positiveAmountSchema.safeParse(extractFinancialAmount(text));
  return parsed.success ? parsed.data : null;
}
function reference(text: string): string {
  return text
    .replace(
      /\b(?:mude|muda|altere|altera|troque|troca|pause|pausa|pausar|suspenda|suspender|reative|reativar|retome|retomar|volte|voltar|a|o|minha|minhas|meu|meus|para|pra|agora|custa|cobrar|dia|vence|vencimento|recorrencia|recorrencias|recorrente|assinatura|assinaturas|conta|contas|despesa|despesas|fixa|fixas)\b/giu,
      " ",
    )
    .replace(/(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*|\d+)(?:[.,]\d{1,2})?\s*(?:reais?|rs?)?/gi, " ")
    .replace(/[?!.,;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function resolutionMessage(resolution: RecurringResolution, term: string): string | null {
  if (resolution.status === "not_found")
    return "N\u00e3o encontrei uma recorr\u00eancia chamada " + term + ".";
  if (resolution.status === "ambiguous")
    return (
      "Encontrei mais de uma recorr\u00eancia relacionada a " +
      term +
      ". Qual deseja alterar? " +
      resolution.rows.map((row, i) => i + 1 + ". " + recurringDisplay(row)).join("; ") +
      "."
    );
  return null;
}
function intentFor(operation: string): RecurringIntentName {
  return operation === "amount"
    ? "edit_recurring_amount"
    : operation === "day"
      ? "edit_recurring_day"
      : operation === "pause"
        ? "pause_recurring"
        : "resume_recurring";
}

export async function routeRecurringIntent({
  text,
  supabase,
}: {
  text: string;
  supabase: AuthedClient;
}): Promise<RecurringIntentResult | null> {
  const folded = fold(text);
  const context = /\b(?:recorr|assinatura|fix|conta)\b/i.test(folded);
  if (TRANSACTION_HINT.test(folded)) return null;
  if (
    /\b(?:todo|cada|mensal|semanal|por)\b/i.test(folded) &&
    amount(text) &&
    /\b(?:dia|mes|semana)\b/i.test(folded)
  )
    return null;
  if (MONTHLY.test(folded)) {
    const rows = await listRecurring(supabase, { includePaused: true });
    const total = recurringMonthlyTotal(rows);
    return direct(
      "query_recurring_monthly_total",
      "query",
      total
        ? "Suas recorr\u00eancias ativas somam " + money(total) + " por m\u00eas."
        : "Voc\u00ea n\u00e3o tem recorr\u00eancias ativas gerando cobran\u00e7as.",
    );
  }
  if (ANNUAL.test(folded)) {
    const rows = await listRecurring(supabase, { includePaused: true });
    const total = recurringAnnualTotal(rows);
    return direct(
      "query_recurring_annual_total",
      "query",
      total
        ? "Suas recorr\u00eancias ativas representam aproximadamente " + money(total) + " por ano."
        : "Voc\u00ea n\u00e3o tem recorr\u00eancias ativas gerando cobran\u00e7as.",
    );
  }
  if (EXPENSIVE.test(folded)) {
    const rows = await listRecurring(supabase, { includePaused: true });
    const row = mostExpensiveRecurring(rows);
    return direct(
      "query_most_expensive_recurring",
      "query",
      row
        ? "Sua recorr\u00eancia mais cara ? " +
            row.description +
            ", equivalente a " +
            money(recurringMonthlyEquivalent(row)) +
            " por m\u00eas."
        : "Voc\u00ea n\u00e3o tem recorr\u00eancias ativas.",
    );
  }
  if (NEXT_DUE.test(folded) && context) {
    const term = reference(text);
    const result = await resolveRecurring(supabase, term);
    const failure = resolutionMessage(result, term);
    if (failure)
      return direct(
        "query_next_recurring_due",
        result.status === "ambiguous" ? "ambiguous" : "not_found",
        failure,
      );
    const next = recurringNextDate(result.row);
    return direct(
      "query_next_recurring_due",
      "query",
      next
        ? "A pr\u00f3xima cobran\u00e7a de " + result.row.description + " \u00e9 em " + next + "."
        : "N\u00e3o h\u00e1 pr\u00f3xima cobran\u00e7a calculada para " +
            result.row.description +
            ".",
      result.row.id,
    );
  }
  if (LIST.test(folded) || (context && /\b(?:quantas|quantos)\b/i.test(folded))) {
    const rows = await listRecurring(supabase, { includePaused: true });
    const active = rows.filter((row) => row.active);
    if (!active.length)
      return direct(
        "list_recurring",
        "query",
        "Voc\u00ea n\u00e3o tem recorr\u00eancias cadastradas.",
      );
    return direct(
      "list_recurring",
      "query",
      "Voc\u00ea possui " +
        active.length +
        " recorr\u00eancias ativas: " +
        active.map(recurringDisplay).join("; ") +
        ".",
    );
  }
  const operation = PAUSE.test(folded)
    ? "pause"
    : RESUME.test(folded)
      ? "resume"
      : AMOUNT_EDIT.test(folded) && amount(text)
        ? "amount"
        : DAY_EDIT.test(folded)
          ? "day"
          : null;
  if (!operation) return null;
  const term = reference(text);
  const result = await resolveRecurring(supabase, term);
  const failure = resolutionMessage(result, term);
  if (failure)
    return direct(
      intentFor(operation),
      result.status === "ambiguous" ? "ambiguous" : "not_found",
      failure,
    );
  const row = result.row;
  if (operation === "amount") {
    const next = amount(text)!;
    const updated = await updateRecurringAmount(supabase, row, next);
    return updated.status === "ok"
      ? direct(
          "edit_recurring_amount",
          "update",
          "Atualizei " +
            row.description +
            " de " +
            money(Number(row.amount)) +
            " para " +
            money(next) +
            ".",
          row.id,
        )
      : direct(
          "edit_recurring_amount",
          "error",
          "N\u00e3o consegui atualizar essa recorr\u00eancia com seguran\u00e7a.",
        );
  }
  if (operation === "day") {
    const nextDay = Number(folded.match(DAY_EDIT)?.[1]);
    const updated = await updateRecurringDay(supabase, row, nextDay);
    return updated.status === "ok"
      ? direct(
          "edit_recurring_day",
          "update",
          "Agora " + row.description + " vence no dia " + nextDay + ".",
          row.id,
        )
      : direct(
          "edit_recurring_day",
          "error",
          "N\u00e3o consegui atualizar o vencimento com seguran\u00e7a.",
        );
  }
  if (operation === "pause") {
    const updated = await pauseRecurring(supabase, row);
    return updated.status === "ok"
      ? direct(
          "pause_recurring",
          "update",
          "Pausei a recorr\u00eancia " +
            row.description +
            ". Ela n\u00e3o gerar\u00e1 novas cobran\u00e7as enquanto estiver pausada.",
          row.id,
        )
      : direct(
          "pause_recurring",
          "error",
          "N\u00e3o consegui pausar essa recorr\u00eancia com seguran\u00e7a.",
        );
  }
  const updated = await resumeRecurring(supabase, row);
  return updated.status === "ok"
    ? direct(
        "resume_recurring",
        "update",
        "Reativei a recorr\u00eancia " + row.description + ".",
        row.id,
      )
    : direct(
        "resume_recurring",
        "error",
        "N\u00e3o consegui reativar essa recorr\u00eancia com seguran\u00e7a.",
      );
}
