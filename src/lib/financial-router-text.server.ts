import { z } from "zod";
import {
  extractFinancialAmounts,
  hasInvalidMoney,
  normalizeFinancialText,
  parseFinancialAmount,
} from "@/lib/financial-value-parser.server";
import { positiveAmountSchema } from "@/lib/financial-validation";
import { type BudgetIntentResult } from "@/lib/financial-budget-intent.server";
import { type FinancialAnalyticsResult } from "@/lib/financial-analytics-intent.server";
import { type ProjectionIntentResult } from "@/lib/financial-projection-intent.server";
import { type InvoiceIntentResult } from "@/lib/financial-invoice-intent.server";
import { type SettlementIntentResult } from "@/lib/financial-settlement-intent.server";

export type FinancialRouterIntent =
  | "delete_transaction"
  | "cancel_recurring"
  | "delete_goal"
  | "create_expense"
  | "create_income"
  | "edit_latest_transaction"
  | "edit_transaction_amount"
  | "edit_transaction_category"
  | "edit_transaction_description"
  | "edit_transaction_date"
  | "edit_transaction_payment"
  | "create_installment"
  | "create_recurring"
  | "list_recurring"
  | "edit_recurring_amount"
  | "edit_recurring_day"
  | "pause_recurring"
  | "resume_recurring"
  | "query_recurring_monthly_total"
  | "query_recurring_annual_total"
  | "query_most_expensive_recurring"
  | "query_next_recurring_due"
  | "create_goal"
  | "set_budget"
  | "update_budget"
  | "query_budget"
  | "query_budget_remaining"
  | "list_budgets"
  | "query_most_committed_budget"
  | "query_exceeded_budgets"
  | "query_attention_budgets"
  | "list_goals"
  | "query_goal_progress"
  | "query_goal_remaining"
  | "contribute_goal"
  | "withdraw_goal"
  | "edit_goal_target"
  | "closest_goal"
  | "complete_goal"
  | "unsupported_goal_deadline"
  | "query_installments"
  | "query_due_today"
  | "query_week_commitments"
  | "query_commitment_total"
  | "query_recurring"
  | "query_balance"
  | "query_income"
  | "query_expense"
  | "query_category_expense_total"
  | "query_category_income_total"
  | "query_largest_expense"
  | "query_top_expense_category"
  | "query_expense_category_breakdown"
  | "query_projection_next_7_days"
  | "query_projection_next_30_days"
  | "query_projection_remaining_month"
  | "query_projection_next_month"
  | "query_projection_month_end_known"
  | "query_projection_unsupported"
  | "query_card_closing"
  | "query_card_due"
  | "query_projected_invoice"
  | "query_projected_card_total"
  | "query_cards_due_period"
  | "settle_card_invoice"
  | "query_card_invoice_payment"
  | "query_card_invoice_payment_amount"
  | "query_error"
  | "date_error";

export type FinancialRouterResult =
  | {
      handled: true;
      intent: FinancialRouterIntent;
      action: string;
      response: string;
      data: {
        deleteVersion?: string;
        deletePhrase?: string;
        deleteDate?: string;
        id?: string;
        commitmentId?: string;
        goalId?: string;
      };
      skipLLM: true;
    }
  | FinancialAnalyticsResult
  | BudgetIntentResult
  | ProjectionIntentResult
  | InvoiceIntentResult
  | SettlementIntentResult
  | { handled: false; skipLLM: false };

const MONEY_PATTERN =
  /(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?/gi;
export const MUTATION_WORDS =
  /\b(gastei|passei|paguei|comprei|recebi|entrou|ganhei|caiu|abastec\w*|coloquei|corrige|corrigir|altera|alterar|verdade|troca|trocar|muda|mudar|renomeia|renomear|parcelad[oa]|parcelas?|todo dia|todo mes|por mes|mensal|mensalmente|semanal|toda semana)\b/i;
export const EXPENSE_WORDS =
  /\b(gastei|paguei|comprei|compra|remedio|farmacia|medicamento|luz|energia|agua|internet|telefone|uber|onibus|lanche|almoco|mercado|supermercado|alimentacao|lazer|educacao|saude)\b/i;
const PASS_EXPENSE_CONTEXT =
  /\b(cart[aã]o|nubank|xp|pix|d[eé]bito|cr[eé]dito|gasolina|combust[ií]vel|etanol|[aá]lcool|diesel|gnv|mercado|supermercado|farm[aá]cia|rem[eé]dio|roupa|lanche|t[eê]nis|tv|mochila|cadeira|celular)\b/i;
export const INCOME_WORDS =
  /\b(recebi|entrou|ganhei|caiu|salario|salary|payment|pagamento|ordenado|wage|comissao)\b/i;
export const REFERENCE_EDIT_WORDS = /\b(?:foi|era)\s+\d/i;
export const EXPLICIT_NEW_EXPENSE_WORDS =
  /\b(?:gastei|paguei|comprei|passei|abastec\w*|coloquei)\b/i;
export const TRANSACTION_EDIT_WORDS =
  /\b(corrige|corrigir|altera|alterar|troca|trocar|muda|mudar|renomeia|renomear|na verdade|esse gasto foi|essa compra foi|esse lancamento foi)\b/i;
export const INSTALLMENT_PATTERN =
  /\b(?:em\s*)?(\d{1,3})\s*(?:x|vezes|parcelas?)\s*(?:(?:de|por)\s*)?(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\b/i;
const INSTALLMENT_TOTAL_PATTERN =
  /(?:por|de|no valor de)?\s*(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?\s+(?:em|dividid[oa]\s+em)\s+(\d{1,3})\s*(?:x|vezes|parcelas?)\b/i;
const INSTALLMENT_PARCELADO_PATTERN =
  /(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s+parcelad[oa]?\s+em\s+(\d{1,3})\s*(?:x|vezes|parcelas?)?\b/i;
const INSTALLMENT_COUNT_TOTAL_PATTERN =
  /\bparcelad[oa]?\s+em\s+(\d{1,3})\s*(?:x|vezes|parcelas?)\s+(?:por|de)\s*(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?\b/i;
const INSTALLMENT_COUNT_DE_AMOUNT_PATTERN =
  /\b(?:vou\s+pagar\s+em|dividi\s+em|ficou\s+em|em)?\s*(\d{1,3})\s+de\s+(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais?|rs?)?\b/i;
export const RECURRING_MARKER =
  /\b(?:todo\s+(?:o\s+)?dia\s+\d{1,2}|todo\s+mes|cada\s+mes|mensal(?:mente)?|por\s+mes|semanal|toda\s+semana)\b/i;
export const RECURRING_DAY_PATTERN = /\b(?:todo\s+(?:o\s+)?dia|(?:no\s+)?dia)\s+(\d{1,2})\b/i;
const STRUCTURED_RECURRENCE_DESCRIPTION =
  /\b(?:por\s+m[e\u00ea]s|todo\s+m[e\u00ea]s|todos\s+os\s+meses|mensalmente|mensal|cada\s+m[e\u00ea]s|todo\s+(?:o\s+)?dia\s+\d{1,2}|(?:no\s+)?dia\s+\d{1,2})\b/gi;
export const GOAL_CONTEXT_WORDS = /\b(meta|objetivo|juntar|guardar)\b/i;
export const GOAL_ACTION_WORDS = /\b(crie|criar|quero|juntar|guardar|objetivo|meta)\b/i;
export const GOAL_EXISTING_PATTERN = /\b(?:na|em uma|em minha|nessa)\s+meta\b/i;
const GOAL_DATE_PATTERN =
  /\b(?:em|ate|até)\s+(?:o\s+)?(?:janeiro|fevereiro|marco|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b.*$/i;

type ParsedInstallment = { total: number; amount: number; totalAmount: number };

export function parseInstallment(text: string): ParsedInstallment | null {
  if (hasInvalidMoney(text)) return null;
  const folded = fold(normalizeFinancialText(text));
  // Prefer the explicit per-installment grammar first. Product numbers can
  // appear immediately before the financial clause (for example, "PS5 em
  // 8x de 360"); the total-first grammar must not consume that product digit.
  const perInstallment = folded.match(INSTALLMENT_PATTERN);
  const totalFirst = folded.match(INSTALLMENT_TOTAL_PATTERN);
  const countFirst = folded.match(INSTALLMENT_COUNT_TOTAL_PATTERN);
  const parcelado = folded.match(INSTALLMENT_PARCELADO_PATTERN);
  const countDeAmount = folded.match(INSTALLMENT_COUNT_DE_AMOUNT_PATTERN);
  const explicitPerInstallment =
    perInstallment && /\b\d{1,3}\s*(?:x|vezes|parcelas?)\s+de\b/i.test(folded)
      ? perInstallment
      : null;
  if (explicitPerInstallment) {
    const total = Number(explicitPerInstallment[1]);
    const amount = validAmount(parseFinancialAmount(explicitPerInstallment[2]!));
    if (!amount || total < 2) return null;
    return { total, amount, totalAmount: amount * total };
  }
  if (countFirst) {
    const total = Number(countFirst[1]);
    const totalAmount = validAmount(parseFinancialAmount(countFirst[2]!));
    if (!totalAmount || total < 2) return null;
    const amount = validAmount(totalAmount / total);
    return amount ? { total, amount, totalAmount } : null;
  }
  const match = totalFirst ?? parcelado;
  if (match) {
    const totalAmount = validAmount(parseFinancialAmount(match[1]!));
    const total = Number(match[2]);
    if (!totalAmount || total < 2) return null;
    const amount = validAmount(totalAmount / total);
    return amount ? { total, amount, totalAmount } : null;
  }
  if (countDeAmount) {
    const total = Number(countDeAmount[1]);
    const amount = validAmount(parseFinancialAmount(countDeAmount[2]!));
    if (!amount || total < 2) return null;
    return { total, amount, totalAmount: amount * total };
  }
  return null;
}

export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function amounts(text: string): number[] {
  return extractFinancialAmounts(text);
}

export function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

export function cleanRecurringDescription(
  text: string,
  fallback = "Compromisso recorrente",
): string {
  const cleaned = text
    .replace(/\b(?:pago|pagar|pagando)\s+(?:a|o|as|os)\s+/giu, "pago ")
    .replace(
      /\b(?:crie|criar|cria|cadastre|cadastrar)\s+(?:uma\s+)?recorr(?:ência|encia)\s+(?:mensal\s+)?(?:de\s+)?/giu,
      " ",
    )
    .replace(/\b(?:todo\s+(?:o\s+)?dia|(?:no\s+)?dia)\s+\d{1,2}\b/giu, " ")
    .replace(/\b(?:todo|cada)\s+(?:o\s+)?m[eê]s\b/giu, " ")
    .replace(/\b(?:mensal(?:mente)?|semanal|toda\s+semana)\b/giu, " ")
    .replace(/\b(?:eu\s+)?(?:pago|pagar|pagando|tenho|quero)\b/giu, " ")
    .replace(MONEY_PATTERN, " ")
    .replace(/\b(?:reais?|rs?)\b/giu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:uma|um)\s+/i, "")
    .replace(/\bassinatura\s+(?:de|da|do)\s+/i, "")
    .replace(/^(?:(?:uma|um)\s+)?(?:para|pra|de|do|da|no|na|em)\s+/i, "")
    .replace(/\s+(?:de|da|do)$/i, "")
    .replace(/\s+(?:todo|cada)$/i, "")
    .replace(/^[,.;:-]+|[,.;:-]+$/g, "")
    .trim();
  const result = (cleaned || fallback).slice(0, 120);
  return /^[a-záàâãéêíóôõúç][^A-Z]/.test(result)
    ? result.charAt(0).toUpperCase() + result.slice(1)
    : result;
}

export function cleanDescription(text: string, fallback: string, dateExpression?: string): string {
  const recurring =
    /\b(?:recorr[eê]ncia|recorrente|assinatura|todo\s+(?:o\s+)?dia|todo\s+m[eê]s|mensal(?:mente)?)\b/i.test(
      text,
    );
  if (recurring) return cleanRecurringDescription(text, fallback);
  const withoutDate = dateExpression ? text.replace(dateExpression, " ") : text;
  const cleaned = withoutDate
    .replace(STRUCTURED_RECURRENCE_DESCRIPTION, " ")
    .replace(
      /\b(gastei|passei|abasteci|abastecer|paguei|comprei|recebi|entrou|ganhei|caiu|de|do|da|no|na|em|meu|minha|uma|um|por|reais?|real)\b/gi,
      " ",
    )
    .replace(MONEY_PATTERN, " ")
    .replace(/\b(hoje|ontem|amanha|amanh\u00e3)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,.;:-]+|[,.;:-]+$/g, "");
  return (cleaned || fallback).slice(0, 120);
}

export function cleanInstallmentDescription(text: string, fallback = "Compra parcelada"): string {
  let cleaned = text
    .replace(/\b(?:comprei|compramos|adquiri|adquirimos)\b/iu, " ")
    .replace(/^\s+(?:uma|um|o|a)\s+/iu, " ");

  // Remove only the financial tail beginning at the installment marker. This
  // deliberately leaves semantic product numbers such as "3D", "75" and
  // "Windows 11" untouched.
  cleaned = cleaned.replace(/\s+(?:em\s+)?\d{1,3}\s*(?:x|vezes|parcelas?)\b.*$/iu, " ");
  cleaned = cleaned
    .replace(/[,;]?\s+(?:foi|era)\s+(?:r\$\s*)?\d[\d.,]*(?:\s*(?:reais?|rs?))?\s*$/iu, " ")
    .replace(/[,;:]\s*(?:r\$\s*)?\d[\d.,]*(?:\s*(?:reais?|rs?))?\s*$/iu, " ")
    .replace(/\s+(?:por|de)\s+(?:r\$\s*)?\d[\d.,]*\s*$/iu, " ")
    .replace(/\s+(?:no|na|em|com)\s+(?:cart[aã]o\s+)?[\p{L}\d][\p{L}\d -]*$/iu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,.;:-]+|[,.;:-]+$/g, "");

  if (!cleaned) return fallback;
  if (!(cleaned.length > 1 && /[a-z]/.test(cleaned[0]!) && /[A-Z]/.test(cleaned[1]!))) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return cleaned
    .split(" ")
    .map((word) =>
      /^[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]{4,}$/.test(word) ? word.charAt(0) + word.slice(1).toLowerCase() : word,
    )
    .join(" ")
    .slice(0, 120);
}
export function categoryFor(text: string, income: boolean): string {
  const normalized = fold(text);
  if (income && /\b(salario|salary|payment|pagamento|ordenado|wage)\b/.test(normalized)) {
    return "Sal\u00e1rio";
  }
  if (/mercado|supermercado|grocer|market/.test(normalized)) return "Mercado";
  if (/alimentacao|almoco|lanche|restaurante|pizza|hamburguer|jantar|padaria|food/.test(normalized))
    return "Alimenta\u00e7\u00e3o";
  if (/remedio|farmacia|medicamento/.test(normalized)) return "Sa\u00fade";
  if (/lazer/.test(normalized)) return "Lazer";
  if (/educacao/.test(normalized)) return "Educa\u00e7\u00e3o";
  if (
    /combustivel|gasolina|etanol|alcool|diesel|\bgnv\b|abastec|\bposto\b/.test(normalized) &&
    !/agua|comida|lanche|almoco|jantar|refeicao|estacionamento/.test(normalized)
  )
    return "Combust\u00edvel";
  if (/uber|gasolina|onibus|transporte/.test(normalized)) return "Transporte";
  if (/netflix|chatgpt|assinatura|subscription/.test(normalized)) return "Assinaturas";
  if (/luz|energia|agua|internet|telefone|conta/.test(normalized)) return "Moradia";
  return "Outros";
}

export function isRecurringCreateSignal(folded: string): boolean {
  return (
    (/\b(?:crie|criar|pago|pagar|assinei)\b/.test(folded) &&
      /\b(?:recorrencia|recorrente|assinatura|assinar)\b/.test(folded)) ||
    /\b(?:todo\s+mes|todo\s+dia|mensal(?:mente)?)\b/.test(folded)
  );
}
export function validAmount(value: number): number | null {
  const parsed = positiveAmountSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function isDeterministicExpenseText(text: string): boolean {
  const folded = fold(text);
  const fuelAction =
    /\babastec\w*\b/.test(folded) ||
    (/\bcoloquei\b/.test(folded) &&
      /\b(gasolina|etanol|alcool|diesel|gnv|combustivel|abastec\w*)\b/.test(folded));
  const passAction = /\bpassei\b/.test(folded) && PASS_EXPENSE_CONTEXT.test(folded);
  return EXPENSE_WORDS.test(folded) || fuelAction || passAction;
}

export function editAmount(parsed: number[], folded: string): { next?: number; previous?: number } {
  if (!parsed.length) return {};
  if (parsed.length === 1) {
    const next = validAmount(parsed[0]!);
    return next === null ? {} : { next };
  }
  if (/\bfoi\s+\d+[.,]?\d*.*\bnao\s+\d+[.,]?\d*/.test(folded)) {
    const next = validAmount(parsed[0]!);
    const previous = validAmount(parsed[1]!);
    return next !== null && previous !== null ? { next, previous } : {};
  }
  const next = validAmount(parsed[parsed.length - 1]!);
  const previous = validAmount(parsed[0]!);
  if (/\b(?:foi|fica|ficou|para)\b/.test(folded))
    return next !== null && previous !== null ? { next, previous } : {};
  return next === null ? {} : { next };
}

export function editDescription(text: string): string | undefined {
  const generic = text.match(/\bpara\s+(.+)$/i);
  if (generic?.[1] && /descri|renomeia/i.test(fold(text)))
    return generic[1]
      .trim()
      .replace(/[.!?]+$/, "")
      .slice(0, 120);
  const match = text.match(/\b(?:descri[^\s]*|renomeia(?:r)?)\s+para\s+(.+)$/iu);
  if (match?.[1])
    return match[1]
      .trim()
      .replace(/[.!?]+$/, "")
      .slice(0, 120);
  const conversational = text.match(/\besse\s+(?:gasto|lan[cç]amento)\s+foi\s+(.+)$/i);
  if (
    conversational?.[1] &&
    /\b(?:hoje|ontem|amanh[aã]|dia\s+\d+|\d{1,2}[/-]\d{1,2})\b/i.test(conversational[1])
  )
    return undefined;
  if (conversational?.[1] && /\bfoi\s+de\b/i.test(text)) return undefined;
  if (conversational?.[1])
    return conversational[1]
      .trim()
      .replace(/[.!?]+$/, "")
      .slice(0, 120);
  return undefined;
}

export function editTerm(text: string, category?: string): string | undefined {
  if (category) return undefined;
  const match = fold(text).match(
    /\b(?:gasto|despesa|compra|receita)\s+(?:de\s+|da\s+|do\s+)?([a-z0-9]+(?:\s+[a-z0-9]+){0,2})/i,
  );
  const term = match?.[1]
    ?.trim()
    .replace(
      /\b(?:ontem|hoje|amanha|amanhã|este mês|mês passado|esta semana|semana passada)\b.*$/i,
      "",
    )
    .replace(/\bde\s*$/i, "")
    .trim();
  if (!term || /^(ontem|hoje|esse|minha|meu)$/i.test(term)) return undefined;
  return term;
}

export function goalTitle(text: string): string | null {
  const title = text
    .replace(/^\s*(?:quero\s+(?:juntar|guardar)|crie|criar|quero|juntar|guardar)\b/iu, " ")
    .replace(/^\s*(?:uma|um)\s+/iu, " ")
    .replace(/\b(?:uma\s+)?meta\b/iu, " ")
    .replace(/\b(?:objetivo)\b/iu, " ")
    .replace(MONEY_PATTERN, " ")
    .replace(
      /\b(hoje|ontem|amanha|amanhã|mensalmente|mensal|por mes|por mês|todo mes|todo mês)\b/gi,
      " ",
    )
    .replace(/\b(?:de|por)\s*$/iu, " ")
    .replace(GOAL_DATE_PATTERN, " ")
    .replace(/^\s*(?:de|para|pra)\s+/iu, " ")
    .replace(/^\s*(?:um|uma)\s+/iu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,.;:-]+|[,.;:-]+$/g, "");
  return title ? title.slice(0, 80) : null;
}

export const goalInputSchema = z.object({
  title: z.string().trim().min(1).max(80),
  target_amount: positiveAmountSchema,
});

export function directResult(
  intent: FinancialRouterIntent,
  action: string,
  response: string,
  data: { id?: string; commitmentId?: string; goalId?: string } = {},
): FinancialRouterResult {
  return { handled: true, intent, action, response, data, skipLLM: true };
}
