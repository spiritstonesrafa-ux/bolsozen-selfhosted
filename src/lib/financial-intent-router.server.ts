import { findPendingDeleteClarification } from "./zen-delete-clarification";
import { readAllById } from "./read-pages.server";
import { z } from "zod";
import type { AuthedClient } from "@/lib/finance.server";
import { toISODate } from "@/lib/finance.server";
import { getLocalDateString, localMonthRange, shiftCivilDate } from "@/lib/local-date";
import { parseNaturalDate, type NaturalDateResult } from "@/lib/date-intent-parser.server";
import {
  extractFinancialAmount,
  extractFinancialAmounts,
  hasInvalidMoney,
  parseFinancialAmount,
} from "@/lib/financial-value-parser.server";
import {
  createCommitment,
  createInstallmentPurchase,
  dueToday,
  frequencyLabel,
  installmentAmountFor,
  serializeCommitment,
  nextDueFromDay,
  listCommitments,
  monthlyEquivalent,
  commitmentInputSchema,
  updateCommitment,
} from "@/lib/commitments.server";
import {
  applyTransactionPatch,
  findMaterializedTransactionForCommitment,
  INSTALLMENT_AMOUNT_EDIT_UNSUPPORTED,
  monthTotals,
  listRecentTransactions,
  transactionPatchSchema,
} from "@/lib/transaction-edit.server";
import { resolveTransaction } from "@/lib/financial-transaction-resolver.server";
import {
  categoryTotal,
  expenseCategoryBreakdown,
  largestExpense,
  type FinancialQueryPeriod,
} from "@/lib/financial-query-engine.server";
import {
  findFinancialCategoryInText,
  normalizeFinancialCategory,
  positiveAmountSchema,
} from "@/lib/financial-validation";
import { routeGoalIntent } from "@/lib/financial-goal-intent.server";
import {
  confirmDeleteTransactionById,
  routeDeleteIntent,
} from "@/lib/financial-delete-intent.server";
import { routeRecurringIntent } from "@/lib/financial-recurring-intent.server";
import { routeBudgetIntent, type BudgetIntentResult } from "@/lib/financial-budget-intent.server";
import {
  routeAnalyticsIntent,
  type FinancialAnalyticsResult,
} from "@/lib/financial-analytics-intent.server";
import {
  routeProjectionIntent,
  type ProjectionIntentResult,
} from "@/lib/financial-projection-intent.server";
import type { CreditCard } from "@/lib/credit-cards.server";
import {
  needsPaymentMethodClarification,
  resolvePaymentFromText,
} from "@/lib/zen-payment-resolution";
import { createTransaction } from "./transaction-create.server";

import {
  routeInvoiceIntent,
  type InvoiceIntentResult,
} from "@/lib/financial-invoice-intent.server";
import {
  routeSettlementIntent,
  type ConversationMessage,
  type SettlementIntentResult,
} from "@/lib/financial-settlement-intent.server";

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
const MUTATION_WORDS =
  /\b(gastei|passei|paguei|comprei|recebi|entrou|ganhei|caiu|abastec\w*|coloquei|corrige|corrigir|altera|alterar|verdade|troca|trocar|muda|mudar|renomeia|renomear|parcelad[oa]|parcelas?|todo dia|todo mes|por mes|mensal|mensalmente|semanal|toda semana)\b/i;
const EXPENSE_WORDS =
  /\b(gastei|paguei|comprei|compra|remedio|farmacia|medicamento|luz|energia|agua|internet|telefone|uber|onibus|lanche|almoco|mercado|supermercado|alimentacao|lazer|educacao|saude)\b/i;
const PASS_EXPENSE_CONTEXT =
  /\b(cart[aã]o|nubank|xp|pix|d[eé]bito|cr[eé]dito|gasolina|combust[ií]vel|etanol|[aá]lcool|diesel|gnv|mercado|supermercado|farm[aá]cia|rem[eé]dio|roupa|lanche|t[eê]nis|tv|mochila|cadeira|celular)\b/i;
const INCOME_WORDS =
  /\b(recebi|entrou|ganhei|caiu|salario|salary|payment|pagamento|ordenado|wage|comissao)\b/i;
const REFERENCE_EDIT_WORDS = /\b(?:foi|era)\s+\d/i;
const EXPLICIT_NEW_EXPENSE_WORDS = /\b(?:gastei|paguei|comprei|passei|abastec\w*|coloquei)\b/i;
export const TRANSACTION_EDIT_WORDS =
  /\b(corrige|corrigir|altera|alterar|troca|trocar|muda|mudar|renomeia|renomear|na verdade|esse gasto foi|essa compra foi|esse lancamento foi)\b/i;
const INSTALLMENT_PATTERN =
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
const GOAL_CONTEXT_WORDS = /\b(meta|objetivo|juntar|guardar)\b/i;
const GOAL_ACTION_WORDS = /\b(crie|criar|quero|juntar|guardar|objetivo|meta)\b/i;
const GOAL_EXISTING_PATTERN = /\b(?:na|em uma|em minha|nessa)\s+meta\b/i;
const GOAL_DATE_PATTERN =
  /\b(?:em|ate|até)\s+(?:o\s+)?(?:janeiro|fevereiro|marco|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b.*$/i;

type ParsedInstallment = { total: number; amount: number; totalAmount: number };

export function parseInstallment(text: string): ParsedInstallment | null {
  const folded = fold(text);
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

function amounts(text: string): number[] {
  return extractFinancialAmounts(text);
}

function money(value: number): string {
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

function isRecurringCreateSignal(folded: string): boolean {
  return (
    (/\b(?:crie|criar|pago|pagar|assinei)\b/.test(folded) &&
      /\b(?:recorrencia|recorrente|assinatura|assinar)\b/.test(folded)) ||
    /\b(?:todo\s+mes|todo\s+dia|mensal(?:mente)?)\b/.test(folded)
  );
}
function validAmount(value: number): number | null {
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

function goalTitle(text: string): string | null {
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

const goalInputSchema = z.object({
  title: z.string().trim().min(1).max(80),
  target_amount: positiveAmountSchema,
});

function directResult(
  intent: FinancialRouterIntent,
  action: string,
  response: string,
  data: { id?: string; commitmentId?: string; goalId?: string } = {},
): FinancialRouterResult {
  return { handled: true, intent, action, response, data, skipLLM: true };
}

type PaymentResolutionOptions = { resolveContrast?: boolean };

const PAYMENT_METHOD_WORDS =
  /\b(?:pix|dinheiro|especie|debito|credito|cartao|cartao de credito|cartao de debito)\b/i;
const NEGATED_PAYMENT_WORDS =
  /\b(?:nao)\s+(?:no|na|em|com|do|da)?\s*(pix|dinheiro|especie|debito|credito|cartao(?: de credito| de debito)?)\b/i;

function positivePaymentClause(text: string, cards: CreditCard[]): string | null {
  const folded = fold(text);
  const negated = NEGATED_PAYMENT_WORDS.exec(folded);
  if (!negated || negated.index === undefined) return null;

  const positive = folded.slice(0, negated.index).trim();
  if (!PAYMENT_METHOD_WORDS.test(positive)) return null;

  const positiveResolution = resolvePaymentFromText(positive, cards);
  if (!positiveResolution.paymentMethod) return null;

  const negativeMethod = /\bpix\b/.test(negated[1]!)
    ? "pix"
    : /\b(?:dinheiro|especie)\b/.test(negated[1]!)
      ? "cash"
      : /\bdebito\b/.test(negated[1]!)
        ? "debit_card"
        : "credit_card";
  if (positiveResolution.paymentMethod === negativeMethod) return null;
  return positive;
}

function paymentForText(
  text: string,
  cards: CreditCard[] = [],
  options: PaymentResolutionOptions = {},
) {
  const source = options.resolveContrast ? (positivePaymentClause(text, cards) ?? text) : text;
  const resolution = resolvePaymentFromText(source, cards);
  if (resolution.dueDayConflict) {
    return {
      error: `O ${resolution.dueDayConflict.cardName} cadastrado vence dia ${resolution.dueDayConflict.actualDueDay ?? "não informado"}, não dia ${resolution.dueDayConflict.requestedDueDay}.`,
    } as const;
  }
  if (resolution.dueDayNoMatch) {
    return {
      error: `Não há cartão ativo cadastrado com vencimento no dia ${resolution.dueDayNoMatch}.`,
    } as const;
  }
  if (resolution.needsCardChoice) {
    const names = cards.map((card) => card.name).join(", ");
    return { error: `Qual cartão você usou? ${names}.` } as const;
  }
  if (resolution.unknownCardName) {
    return {
      error: `Não encontrei o cartão ${resolution.unknownCardName} entre os seus cartões ativos. Escolha outro cartão ou uma forma de pagamento.`,
    } as const;
  }
  if (resolution.paymentMethod === "credit_card" && !resolution.cardId) {
    return {
      error:
        "Você ainda não tem um cartão cadastrado. Cadastre um cartão antes de associar este gasto ao crédito.",
    } as const;
  }
  return {
    payment_method: resolution.paymentMethod,
    card_id: resolution.cardId,
    card_name: resolution.cardName,
  } as const;
}

async function createGoal(
  supabase: AuthedClient,
  userId: string,
  input: { title: string; target_amount: number },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const parsed = goalInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados da meta inválidos." };
  const { data, error } = await supabase
    .from("goals")
    .insert({
      user_id: userId,
      title: parsed.data.title,
      target_amount: parsed.data.target_amount,
    })
    .select("id")
    .maybeSingle();
  if (error || !data?.id) {
    return { ok: false, error: error?.message ?? "Não foi possível criar a meta." };
  }
  return { ok: true, id: data.id };
}

type CommitmentOnceResult =
  | {
      ok: true;
      duplicate: boolean;
      compromissoId: string;
      parcelaMaterializada?: boolean;
      transacaoId?: string;
    }
  | { ok: false; erro: string };

async function createCommitmentOnce(
  supabase: AuthedClient,
  userId: string,
  input: z.infer<typeof commitmentInputSchema>,
  options: { operationId: string; confirmed: boolean },
): Promise<CommitmentOnceResult> {
  if (input.tipo === "installment") {
    const result = await createInstallmentPurchase(supabase, userId, input, options);
    if (!result.ok) return { ok: false, erro: result.erro };
    return {
      ok: true,
      duplicate: result.duplicate,
      compromissoId: result.compromissoId,
      parcelaMaterializada: result.parcela_materializada,
      ...(result.transacao_id ? { transacaoId: result.transacao_id } : {}),
    };
  }
  const existing = await listCommitments(supabase, { term: input.descricao });
  const duplicate = existing.find(
    (row) =>
      row.commitment_type === input.tipo &&
      Number(row.amount) === input.valor &&
      row.description.trim().toLowerCase() === input.descricao.trim().toLowerCase() &&
      (input.tipo !== "recurring" ||
        input.dia_vencimento === undefined ||
        row.due_day === input.dia_vencimento),
  );
  if (duplicate) return { ok: true, duplicate: true, compromissoId: duplicate.id };
  const result = await createCommitment(supabase, userId, input);
  if (!result.ok) return { ok: false, erro: result.erro };
  return { ok: true, duplicate: false, compromissoId: result.compromisso.id };
}

function addDays(iso: string, days: number): string {
  return shiftCivilDate(iso, days);
}

function installmentTerm(folded: string): string | undefined {
  const match = folded.match(/\b(?:do|da|de)\s+([a-z0-9][a-z0-9 -]{1,40}?)(?:\?|$)/i);
  const term = match?.[1]
    ?.trim()
    .replace(
      /\b(?:ontem|hoje|amanha|amanhã|este mês|mês passado|esta semana|semana passada)\b.*$/i,
      "",
    )
    .replace(/\bde\s*$/i, "")
    .trim();
  if (!term || /^(mes|parcelamento|parcelamentos|parcelas?)$/i.test(term)) return undefined;
  return term;
}

function installmentText(row: {
  descricao: string;
  parcela_atual: number;
  total_parcelas: number;
  valor_parcela: number;
  parcelas_restantes: number;
  valor_restante: number;
  proxima?: string | null;
}): string {
  const next = row.proxima ? ", pr\u00f3xima cobran\u00e7a " + row.proxima : "";
  return (
    row.descricao +
    ", parcela " +
    row.parcela_atual +
    " de " +
    row.total_parcelas +
    ", " +
    money(row.valor_parcela) +
    (row.parcelas_restantes === 1
      ? " nesta parcela. Ainda falta "
      : " nesta parcela. Ainda faltam ") +
    row.parcelas_restantes +
    (row.parcelas_restantes === 1 ? " parcela, totalizando " : " parcelas, totalizando ") +
    money(row.valor_restante) +
    next
  );
}

async function periodTotals(
  supabase: AuthedClient,
  period: { start: string; end: string },
  payment?: string,
  category?: string,
): Promise<{ income: number; expense: number; balance: number }> {
  const all = await readAllById((after) => {
    const q = supabase
      .from("transactions")
      .select("id, kind, amount, category, payment_method", { count: "exact" })
      .gte("occurred_at", period.start)
      .lte("occurred_at", period.end)
      .order("id")
      .limit(1000);
    return after ? q.gt("id", after) : q;
  });
  const rows = all.filter(
    (r) => (!payment || r.payment_method === payment) && (!category || r.category === category),
  );
  const income = rows
    .filter((row) => row.kind === "income")
    .reduce((sum, row) => sum + Number(row.amount), 0);
  const expense = rows
    .filter((row) => row.kind === "expense")
    .reduce((sum, row) => sum + Number(row.amount), 0);
  return { income, expense, balance: income - expense };
}
function queryPeriod(dateIntent: NaturalDateResult): FinancialQueryPeriod {
  if (dateIntent.kind === "period") return dateIntent.period;
  if (dateIntent.kind === "point") {
    return { start: dateIntent.date, end: dateIntent.date, label: dateIntent.expression };
  }
  return { ...localMonthRange(), label: "este mês" };
}

function queryLabel(period: FinancialQueryPeriod): string {
  return period.label
    .replace("este mÃªs", "este mês")
    .replace("mÃªs passado", "mês passado")
    .replace("esta semana", "esta semana");
}

export function queryCategoryCandidate(folded: string): string | undefined {
  const candidate = folded
    .match(
      /\b(?:com|de|em)\s+([a-z0-9]+(?:\s+[a-z0-9]+){0,2}?)(?=\s+(?:este|essa|esse|m[eê]s|semana|hoje|ontem|julho|agosto|setembro|outubro|novembro|dezembro|janeiro|fevereiro|marco|abril|maio|junho)|[?!.,]|$)/i,
    )?.[1]
    ?.trim();
  if (
    candidate &&
    /^(?:\d{1,3}\s*x|\d{1,3}\s*(?:vezes|parcelas?)|(?:uma?|duas?|dois|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\s+(?:vezes|parcelas?))$/i.test(
      candidate,
    )
  ) {
    return undefined;
  }
  return candidate;
}

function isUnsupportedInstallmentConversion(folded: string): boolean {
  return (
    /\b(?:gasto|compra|lancamento)\b.*\b(?:foi|era)\s+parcelad[oa]\b/.test(folded) &&
    /\b(?:\d{1,3}\s*(?:x|vezes|parcelas?)|(?:uma?|duas?|dois|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)\s+(?:vezes|parcelas?))\b/.test(
      folded,
    )
  );
}

export function isFinancialQuery(folded: string): boolean {
  return /\b(quanto|qual|quais|meus|minha|onde|categoria|total|gastos?|despesas?|receitas?)\b/.test(
    folded,
  );
}

function formatQueryDate(value: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(
    new Date(value + "T12:00:00Z"),
  );
}
async function routeQuery(
  folded: string,
  supabase: AuthedClient,
  dateIntent: NaturalDateResult,
): Promise<FinancialRouterResult | null> {
  const period = queryPeriod(dateIntent);
  const label = queryLabel(period);
  const querySignal = isFinancialQuery(folded);
  const category = findFinancialCategoryInText(folded);
  const incomeQuery = /\b(recebi|entrou|receita|receitas|ganhei)\b/.test(folded);
  const expenseQuery = /\b(gastei|gasto|gastos|despesa|despesas|saiu)\b/.test(folded);

  if (querySignal && category && (incomeQuery || expenseQuery)) {
    const result = await categoryTotal(
      supabase,
      period,
      incomeQuery && !expenseQuery ? "income" : "expense",
      category,
    );
    const kindLabel = incomeQuery && !expenseQuery ? "recebeu" : "gastou";
    const noun = incomeQuery && !expenseQuery ? "de" : "com";
    const intent =
      incomeQuery && !expenseQuery ? "query_category_income_total" : "query_category_expense_total";
    return directResult(
      intent,
      "query",
      result.count
        ? `Você ${kindLabel} ${money(result.total)} ${noun} ${category} em ${label} em ${result.count} lançamento${result.count === 1 ? "" : "s"}.`
        : `Você não teve ${incomeQuery && !expenseQuery ? "receitas" : "gastos"} de ${category} em ${label}.`,
    );
  }

  if (querySignal && (expenseQuery || incomeQuery) && !category) {
    const candidate = queryCategoryCandidate(folded);
    if (candidate === "isso" || candidate === "aquilo") {
      return directResult("query_error", "ambiguous", "Qual categoria você quer consultar?");
    }
    const topCategoriesQuery =
      /\b(?:\d+|tres|três|cinco|maiores?|top)\b.*\bcategorias?\b/.test(folded) ||
      /\bcategorias?\b.*\b(?:mais|maiores?|pesou|consumiram)\b/.test(folded);
    if (
      candidate &&
      !topCategoriesQuery &&
      !/recorrencia|assinatura|compromisso|parcelamento/.test(candidate)
    ) {
      return directResult(
        "query_error",
        "unknown_category",
        `Não reconheci a categoria '${candidate}'. Posso consultar Mercado, Alimentação, Transporte ou Salário.`,
      );
    }
  }

  if (
    querySignal &&
    !/\b(?:\d+|tres|três|cinco|maiores?|top)\b.*\bcategorias?\b/.test(folded) &&
    /\b(maior|maiores)\b.*\b(gasto|despesa)\b/.test(folded)
  ) {
    const result = await largestExpense(supabase, period);
    if (!result.row) {
      return directResult("query_largest_expense", "query", `Você não teve despesas em ${label}.`);
    }
    const description = result.row.description?.trim();
    return directResult(
      "query_largest_expense",
      "query",
      `Seu maior gasto em ${label} foi ${money(Number(result.row.amount))} em ${result.row.category}${description ? ` (${description})` : ""}, em ${formatQueryDate(result.row.occurred_at)}.`,
    );
  }

  if (
    querySignal &&
    (/\b(qual|onde)\b.*\b(categoria|gastei|gasto)\b/.test(folded) ||
      /\bmaior categoria\b|\bcategoria que mais pesou\b/.test(folded))
  ) {
    const result = await expenseCategoryBreakdown(supabase, period);
    if (!result.categories.length) {
      return directResult(
        "query_top_expense_category",
        "query",
        `Você não teve despesas em ${label}.`,
      );
    }
    const top = result.categories[0]!;
    return directResult(
      "query_top_expense_category",
      "query",
      `Sua maior categoria de gastos em ${label} foi ${top.category}, com ${money(top.total)}.`,
    );
  }

  if (querySignal && /\b(gastei|gastos?|despesas?)\b.*\bpor\s+categoria\b/.test(folded)) {
    const result = await expenseCategoryBreakdown(supabase, period);
    if (!result.categories.length) {
      return directResult(
        "query_expense_category_breakdown",
        "query",
        `Você não teve despesas em ${label}.`,
      );
    }
    const lines = result.categories
      .map((item, index) => `${index + 1}. ${item.category} — ${money(item.total)}`)
      .join("; ");
    return directResult(
      "query_expense_category_breakdown",
      "query",
      `Em ${label}: ${lines}. Total: ${money(result.total)}.`,
    );
  }

  if (
    /\b(tenho|quais|quantas|quanto)\b.*\b(parcelamento|parcelamentos|parcela|parcelas|falta|faltam)\b/.test(
      folded,
    )
  ) {
    const term = installmentTerm(folded);
    const commitments = (await listCommitments(supabase, { term })).filter(
      (row) => row.commitment_type === "installment",
    );
    if (!commitments.length) {
      return directResult(
        "query_installments",
        "query",
        term
          ? "N\u00e3o encontrei parcelamentos ativos relacionados a " + term + "."
          : "Voc\u00ea n\u00e3o tem parcelamentos ativos cadastrados.",
      );
    }
    const formatted = commitments.map((row) => {
      const total = row.installment_total ?? 0;
      const current = row.installment_current ?? 1;
      const serialized = serializeCommitment(row);
      return installmentText({
        descricao: row.description,
        parcela_atual: current,
        total_parcelas: total,
        valor_parcela: serialized.valor,
        parcelas_restantes: serialized.parcelas_restantes ?? 0,
        valor_restante: serialized.valor_restante ?? 0,
        proxima: row.next_charge_at,
      });
    });
    return directResult(
      "query_installments",
      "query",
      "Voc\u00ea tem " +
        formatted.length +
        " parcelamento" +
        (formatted.length === 1 ? "" : "s") +
        " ativo" +
        (formatted.length === 1 ? "" : "s") +
        ": " +
        formatted.join("; ") +
        ".",
    );
  }

  if (/\b(venc|vence|vencendo)\b.*\bhoje\b/.test(folded)) {
    const rows = await dueToday(supabase);
    return directResult(
      "query_due_today",
      "query",
      rows.length
        ? "Hoje vencem: " +
            rows
              .map((row) => row.description + ", " + money(installmentAmountFor(row)))
              .join("; ") +
            "."
        : "Hoje n\u00e3o h\u00e1 compromissos vencendo.",
    );
  }

  if (/\b(compromet\w*|compromisso\w*)\b.*\bmes\b/.test(folded)) {
    const rows = (await listCommitments(supabase)).filter(
      (row) => row.transaction_kind === "expense",
    );
    const total = rows.reduce((sum, row) => sum + monthlyEquivalent(row), 0);
    const details = rows
      .map((row) => row.description + " " + money(monthlyEquivalent(row)))
      .join("; ");
    return directResult(
      "query_commitment_total",
      "query",
      rows.length
        ? "Seu comprometimento mensal atual \u00e9 de " + money(total) + ": " + details + "."
        : "Voc\u00ea n\u00e3o tem compromissos financeiros ativos neste m\u00eas.",
    );
  }

  if (
    /\b(recorrencia|recorrencias|assinatura|assinaturas)\b/.test(folded) &&
    !isRecurringCreateSignal(folded)
  ) {
    const rows = (await listCommitments(supabase)).filter(
      (row) => row.commitment_type === "recurring",
    );
    return directResult(
      "query_recurring",
      "query",
      rows.length
        ? "Voc\u00ea tem " +
            rows.length +
            " recorr\u00eancia" +
            (rows.length === 1 ? "" : "s") +
            " cadastrada" +
            (rows.length === 1 ? "" : "s") +
            ": " +
            rows
              .map(
                (row) =>
                  row.description +
                  ", " +
                  money(installmentAmountFor(row)) +
                  " (" +
                  frequencyLabel(row) +
                  ")",
              )
              .join("; ") +
            "."
        : "Voc\u00ea n\u00e3o tem recorr\u00eancias ou assinaturas cadastradas.",
    );
  }

  if (/\b(compromisso|compromissos)\b.*\b(semana|dias?)\b/.test(folded)) {
    const today = getLocalDateString();
    const end = addDays(today, 7);
    const rows = (await listCommitments(supabase)).filter(
      (row) => !!row.next_charge_at && row.next_charge_at >= today && row.next_charge_at <= end,
    );
    return directResult(
      "query_week_commitments",
      "query",
      rows.length
        ? "Nesta semana vencem: " +
            rows
              .map(
                (row) =>
                  row.description +
                  ", " +
                  money(installmentAmountFor(row)) +
                  " em " +
                  row.next_charge_at,
              )
              .join("; ") +
            "."
        : "N\u00e3o h\u00e1 compromissos vencendo nos pr\u00f3ximos 7 dias.",
    );
  }

  const periodQuery =
    /\b(quanto|qual)\b.*\b(gastei|saiu|entrou|saldo|despesas?|receitas?)\b/.test(folded) &&
    dateIntent.kind === "period";
  if (periodQuery && dateIntent.kind === "period") {
    const totals = await periodTotals(supabase, dateIntent.period);
    if (/\bsaldo\b/.test(folded)) {
      return directResult(
        "query_balance",
        "query",
        "No período de " +
          dateIntent.period.label +
          ", entraram " +
          money(totals.income) +
          " e saíram " +
          money(totals.expense) +
          ". Seu saldo foi " +
          money(totals.balance) +
          ".",
      );
    }
    if (/\b(entrou|receita|receitas)\b/.test(folded)) {
      return directResult(
        "query_income",
        "query",
        "Entraram " + money(totals.income) + " no período de " + dateIntent.period.label + ".",
      );
    }
    return directResult(
      "query_expense",
      "query",
      "Você gastou " + money(totals.expense) + " no período de " + dateIntent.period.label + ".",
    );
  }
  if (/\b(saldo|entrou|saiu|receita|receitas|despesa|despesas)\b.*\bmes\b/.test(folded)) {
    const totals = await monthTotals(supabase);
    if (/\bsaldo\b/.test(folded)) {
      return directResult(
        "query_balance",
        "query",
        "Neste m\u00eas entraram " +
          money(totals.income) +
          " e sa\u00edram " +
          money(totals.expense) +
          ". Seu saldo do m\u00eas \u00e9 " +
          money(totals.balance) +
          ".",
      );
    }
    if (/\b(entrou|receita|receitas)\b/.test(folded)) {
      return directResult(
        "query_income",
        "query",
        "Neste m\u00eas entraram " + money(totals.income) + ".",
      );
    }
    return directResult(
      "query_expense",
      "query",
      "Neste m\u00eas sa\u00edram " + money(totals.expense) + ".",
    );
  }

  return null;
}

export async function routeFinancialIntent({
  text,
  supabase,
  userId,
  cards = [],
  conversation = [],
  operationId = crypto.randomUUID(),
}: {
  text: string;
  supabase: AuthedClient;
  userId: string;
  cards?: CreditCard[];
  conversation?: ConversationMessage[];
  operationId?: string;
}): Promise<FinancialRouterResult> {
  const confirmation = /\s+confirmo nova compra[.!]?$/iu;
  const confirmed = confirmation.test(text.trim());
  const normalized = text
    .trim()
    .replace(confirmation, "")
    .replace(
      /^((?:gastei|paguei|comprei)\b.+?\b(?:pix|dinheiro|d[eé]bito))\s*,?\s+n[aã]o (?:no|em) (?:cart[aã]o|pix|dinheiro|d[eé]bito)[.!]?$/i,
      "$1",
    );
  const folded = fold(normalized);
  if (!normalized) return { handled: false, skipLLM: false };

  if (
    /\b(?:nao|nunca|jamais|nem)\b.*\b(?:gastei|comprei|passei|paguei|recebi|entrou|ganhei|caiu|abasteci|coloquei|quitei|abati|foi|era|confirmo|apag\w*|exclu\w*|remov\w*|delet\w*|cancel\w*|registr\w*|lanc\w*)\b/s.test(
      folded,
    ) ||
    /^(?:nao|nunca|jamais)\b.*\d/s.test(folded)
  ) {
    return directResult(
      "query_error",
      "cancelled",
      "Não alterei nada. Se quiser corrigir um lançamento, informe qual e o valor correto.",
    );
  }
  if (hasInvalidMoney(normalized))
    return directResult(
      "query_error",
      "ambiguous",
      "Não reconheci o valor. Informe a quantia completa, por exemplo R$ 1.234,56.",
    );

  // A time span is never a monetary value. Resolve it before any write path.
  const readQuestion =
    /\b(?:quanto|quantos|quantas|qual|quais|quando|onde|como|quanto\s+ja)\b/.test(folded) ||
    normalized.endsWith("?");
  const rolling = /\bultimos?\s+(\d+)\s+dias?\b/.exec(folded);
  if (
    rolling &&
    (readQuestion || /\b(?:gastei|recebi|saldo|gastos|despesas|receitas)\b/.test(folded))
  ) {
    const days = Number(rolling[1]);
    if (
      days < 1 ||
      days > 3660 ||
      !/\b(gasto|gastos|despesas?|gastei|saiu|saldo|recebi|entrou|receitas?)\b/.test(folded) ||
      /\b(cartao|credito|debito|dinheiro)\b/.test(folded)
    )
      return directResult(
        "query_error",
        "ambiguous",
        "Pode especificar o período e a categoria da consulta?",
      );
    const end = getLocalDateString();
    const pix = /\bpix\b/.test(folded);
    const category = findFinancialCategoryInText(folded);
    try {
      const totals = await periodTotals(
        supabase,
        { start: shiftCivilDate(end, 1 - days), end },
        pix ? "pix" : undefined,
        category,
      );
      const label =
        " nos últimos " +
        days +
        " dias" +
        (pix ? " via Pix" : "") +
        (category ? " em " + category : "");
      if (/\bsaldo\b/.test(folded))
        return directResult(
          "query_balance",
          "query",
          "Seu saldo" + label + " foi " + money(totals.balance) + ".",
        );
      if (/\b(recebi|entrou|receitas?)\b/.test(folded))
        return directResult(
          "query_income",
          "query",
          "Entraram " + money(totals.income) + label + ".",
        );
      return directResult(
        "query_expense",
        "query",
        "Você gastou " + money(totals.expense) + label + ".",
      );
    } catch {
      return directResult(
        "query_error",
        "error",
        "Não consegui consultar o período completo. Tente novamente.",
      );
    }
  }
  const deletion = findPendingDeleteClarification(conversation, normalized);
  if (deletion?.kind === "confirmation")
    return confirmDeleteTransactionById(supabase, deletion.transactionId, deletion.version);

  // Recurrence creation must claim its own incomplete flow before budget,
  // query, or generic fallback routers can reinterpret words like
  // "assinatura" and a monthly amount.
  if (isRecurringCreateSignal(folded) && !INCOME_WORDS.test(folded)) {
    const hasAmount = extractFinancialAmount(normalized) !== null;
    const hasDay = RECURRING_DAY_PATTERN.test(folded);
    if (!hasAmount || !hasDay) {
      return directResult(
        "create_recurring",
        "clarification",
        !hasAmount && !hasDay
          ? "Qual o valor e em que dia do mês você paga essa recorrência?"
          : !hasAmount
            ? "Qual o valor da recorrência?"
            : "Em que dia do mês você paga essa recorrência?",
      );
    }
  }
  try {
    // 26D claims explicit card-invoice payments and their read-only queries
    // before generic invoice/expense routing; ambiguous card purchases remain
    // available to the transaction path below.
    const settlementResult = await routeSettlementIntent({
      text: normalized,
      supabase,
      userId,
      conversation,
    });
    if (settlementResult) {
      console.info(
        "[FIN_ROUTER_" +
          (settlementResult.action === "write" ? "WRITE" : "QUERY") +
          "] intent=" +
          settlementResult.intent,
      );
      return settlementResult;
    }
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] settlement_intent_error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "Não consegui confirmar o resultado. Confira a fatura e o Histórico antes de tentar novamente.",
    );
  }

  try {
    if (/^(?:sim|confirmo|pode pagar|pode registrar)[.! ]*$/i.test(normalized)) {
      return directResult(
        "query_error",
        "ambiguous",
        "Confirmação vaga. Peça novamente a operação com a referência completa.",
      );
    }
    const deleteResult = await routeDeleteIntent({
      text: normalized,
      supabase,
      userId,
      conversation,
    });
    if (deleteResult) {
      console.info(
        "[FIN_ROUTER_DELETE_" +
          (deleteResult.action === "confirm_required"
            ? "REQUEST"
            : deleteResult.action === "confirmed"
              ? "CONFIRM"
              : "CANCELLED") +
          "] intent=" +
          deleteResult.intent +
          " status=" +
          deleteResult.action,
      );
      return deleteResult;
    }
  } catch (error) {
    console.error(
      "[FIN_ROUTER_DELETE_CANCELLED] status=error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "N\u00e3o consegui concluir a exclus\u00e3o com seguran\u00e7a. Nenhum dado foi confirmado como removido.",
    );
  }
  if (!isRecurringCreateSignal(folded)) {
    try {
      const budgetResult = await routeBudgetIntent({ text: normalized, supabase, userId });
      if (budgetResult) {
        const isWrite = budgetResult.action === "write";
        console.info(
          "[FIN_ROUTER_" + (isWrite ? "WRITE" : "QUERY") + "] intent=" + budgetResult.intent,
        );
        return budgetResult;
      }
    } catch (error) {
      console.error(
        "[FIN_ROUTER_QUERY] budget_intent_error type=" +
          (error instanceof Error ? error.name : "unknown"),
      );
      return directResult(
        "query_error",
        "error",
        "Não consegui consultar seu orçamento agora. Tente novamente em alguns instantes.",
      );
    }
  }

  // Invoice questions must be recognized before the generic date parser;
  // words such as "vence" and "este mês" can otherwise be interpreted as
  // transaction-date intent before the read-only billing query gets a chance.
  try {
    const invoiceResult = await routeInvoiceIntent({ text: normalized, supabase, userId });
    if (invoiceResult) {
      console.info("[FIN_ROUTER_QUERY] intent=" + invoiceResult.intent);
      return invoiceResult;
    }
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] invoice_intent_error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "Não consegui consultar sua fatura projetada agora. Tente novamente em alguns instantes.",
    );
  }

  const dateIntent = parseNaturalDate(normalized);
  if (dateIntent.kind === "point" || dateIntent.kind === "period") {
    console.info(
      "[DATE_ROUTER] parsed kind=" + dateIntent.kind + " expression=" + dateIntent.expression,
    );
  }
  if (dateIntent.kind === "ambiguous") {
    console.warn("[DATE_ROUTER] ambiguous reason=" + dateIntent.reason);
    return directResult(
      "date_error",
      "ambiguous",
      "Entendi o lançamento, mas não consegui identificar a data com segurança. Informe a data como 'ontem', 'dia 5' ou '05/08'.",
    );
  }

  try {
    const goalResult = await routeGoalIntent({ text: normalized, supabase, userId, operationId });
    if (goalResult) {
      const isWrite = [
        "contribute_goal",
        "withdraw_goal",
        "edit_goal_target",
        "complete_goal",
      ].includes(goalResult.intent);
      console.info(
        "[FIN_ROUTER_" + (isWrite ? "WRITE" : "QUERY") + "] intent=" + goalResult.intent,
      );
      return goalResult;
    }
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] goal_intent_error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "N\u00e3o consegui processar essa meta agora. Tente novamente em instantes.",
    );
  }
  try {
    const recurringResult = await routeRecurringIntent({ text: normalized, supabase });
    if (recurringResult) {
      const write = [
        "edit_recurring_amount",
        "edit_recurring_day",
        "pause_recurring",
        "resume_recurring",
      ].includes(recurringResult.intent);
      console.info(
        "[FIN_ROUTER_" + (write ? "WRITE" : "QUERY") + "] intent=" + recurringResult.intent,
      );
      return recurringResult;
    }
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] recurring_intent_error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "N\u00e3o consegui processar essa recorr\u00eancia com seguran\u00e7a.",
    );
  }

  try {
    const projectionResult = await routeProjectionIntent({ text: normalized, supabase, userId });
    if (projectionResult) {
      console.info("[FIN_ROUTER_QUERY] intent=" + projectionResult.intent);
      return projectionResult;
    }
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] projection_router_error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "N\u00e3o consegui calcular seus compromissos agora. Tente novamente.",
    );
  }

  if (isUnsupportedInstallmentConversion(folded)) {
    return directResult(
      "query_error",
      "unsupported",
      "Não consigo converter automaticamente um gasto já registrado em parcelamento. Nenhum dado foi alterado.",
    );
  }

  let query: FinancialRouterResult | null;
  try {
    query = TRANSACTION_EDIT_WORDS.test(folded)
      ? null
      : await routeQuery(folded, supabase, dateIntent);
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] error type=" + (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "N\u00e3o consegui consultar seus compromissos agora. Tente novamente em alguns instantes.",
    );
  }
  if (query && query.handled) {
    if (query.intent.startsWith("query_")) {
      console.info("[FIN_ROUTER_QUERY] intent=" + query.intent);
    }
    return query;
  }
  try {
    const analyticsResult = await routeAnalyticsIntent({ text: normalized, supabase, userId });
    if (analyticsResult) {
      console.info("[FIN_ROUTER_QUERY] intent=" + analyticsResult.intent);
      return analyticsResult;
    }
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] analytics_intent_error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return directResult(
      "query_error",
      "error",
      "Não consegui analisar esse período agora. Tente novamente em alguns instantes.",
    );
  }
  if (
    readQuestion &&
    /\b(gastei|recebi|paguei|comprei|saiu|entrou|gastos?|despesas?|receitas?|saldo)\b/.test(folded)
  )
    return directResult(
      "query_error",
      "ambiguous",
      "Pode esclarecer o período ou a categoria da consulta?",
    );
  const goalIntent =
    GOAL_CONTEXT_WORDS.test(folded) &&
    GOAL_ACTION_WORDS.test(folded) &&
    !GOAL_EXISTING_PATTERN.test(folded);
  if (goalIntent) {
    const parsedAmounts = amounts(normalized);
    if (parsedAmounts.length !== 1) return { handled: false, skipLLM: false };
    const amount = validAmount(parsedAmounts[0]!);
    const title = goalTitle(normalized);
    if (!amount || !title) return { handled: false, skipLLM: false };

    // A tabela goals atual não possui target_date; não inventamos nem persistimos uma data.
    const { data: duplicate, error: duplicateError } = await supabase
      .from("goals")
      .select("id")
      .eq("user_id", userId)
      .eq("title", title)
      .eq("target_amount", amount)
      .eq("completed", false)
      .maybeSingle();
    if (!duplicateError && duplicate?.id) {
      return directResult(
        "create_goal",
        "duplicate",
        "Essa meta já está cadastrada: " + title + " de " + money(amount) + ".",
        { goalId: duplicate.id },
      );
    }

    const result = await createGoal(supabase, userId, {
      title,
      target_amount: amount,
    });
    if (!result.ok) {
      return directResult(
        "create_goal",
        "create",
        "Não consegui criar sua meta com segurança: " + result.error,
      );
    }
    return directResult(
      "create_goal",
      "create",
      "Criei sua meta de " + money(amount) + " para " + title + ".",
      { goalId: result.id },
    );
  }

  const parsedAmounts = amounts(normalized);
  const installment = INSTALLMENT_PATTERN.exec(folded);
  const parsedInstallment = parseInstallment(normalized);
  const hasInstallmentIntent = !!installment || !!parsedInstallment;
  const paymentEdit =
    /\b(?:pix|dinheiro|especie|debito|credito|cartao|cartao de credito|cartao de debito)\b/.test(
      folded,
    ) && /\b(?:foi|era|paguei|pagamento|troca|muda|coloca|coloque|na verdade)\b/.test(folded);
  const categoryCorrection =
    !!findFinancialCategoryInText(normalized) && /\b(?:era|foi)\b.*\bnao\b/.test(folded);
  const explicitNewExpenseSignal =
    EXPLICIT_NEW_EXPENSE_WORDS.test(folded) && isDeterministicExpenseText(normalized);
  const strongExplicitEditSignal =
    TRANSACTION_EDIT_WORDS.test(folded) ||
    categoryCorrection ||
    (dateIntent.kind === "point" && /\b(?:esse|essa)\s+(?:gasto|compra|lancamento)\b/.test(folded));
  const weakEditLanguage = REFERENCE_EDIT_WORDS.test(folded);
  const explicitEditSignal =
    strongExplicitEditSignal || (weakEditLanguage && !explicitNewExpenseSignal);
  const completeNewExpense = parsedAmounts.length === 1 && explicitNewExpenseSignal;
  if (
    !MUTATION_WORDS.test(folded) &&
    !REFERENCE_EDIT_WORDS.test(folded) &&
    !paymentEdit &&
    !categoryCorrection
  )
    return { handled: false, skipLLM: false };

  if (parsedAmounts.some((value) => validAmount(value) === null)) {
    console.warn("[FIN_ROUTER] validation_error reason=invalid_amount");
    return { handled: false, skipLLM: false };
  }

  // A just-created installment without a payment method has an unambiguous
  // conversational target. Resolve short human follow-ups here before the
  // generic transaction editor; the latter has no commitment context and can
  // otherwise fall through to AI. Multiple candidates remain read-only.
  const naturalPayment = paymentEdit
    ? paymentForText(normalized, cards, { resolveContrast: true })
    : null;
  const naturalInstallmentCardFollowUp =
    paymentEdit &&
    !hasInstallmentIntent &&
    parsedAmounts.length === 0 &&
    /^(?:foi|era|coloca(?:r)?|essa compra foi|a compra .+ foi)\b/iu.test(normalized) &&
    !!naturalPayment &&
    !("error" in naturalPayment) &&
    naturalPayment.payment_method === "credit_card" &&
    !!naturalPayment.card_id;
  naturalInstallmentCardFlow: {
    if (naturalInstallmentCardFollowUp) {
      const payment = paymentForText(normalized, cards, { resolveContrast: true });
      if ("error" in payment) return directResult("create_installment", "payment", payment.error);
      if (payment.payment_method !== "credit_card" || !payment.card_id) {
        return { handled: false, skipLLM: false };
      }
      const unassigned = (await listCommitments(supabase)).filter(
        (row) =>
          row.commitment_type === "installment" &&
          row.payment_method === null &&
          row.card_id === null,
      );
      const reference = normalized
        .match(/\b(?:a\s+)?compra\s+(.+?)\s+foi\b/iu)?.[1]
        ?.trim()
        .replace(/^(?:do|da|de|um|uma|o|a)\s+/iu, "");
      const referenced = reference
        ? unassigned.filter((row) => fold(row.description).includes(fold(reference)))
        : unassigned;
      const candidates = reference && referenced.length ? referenced : unassigned;
      if (candidates.length > 1) {
        return directResult(
          "query_error",
          "ambiguous",
          "Você está falando de qual compra? Encontrei mais de um parcelamento recente sem cartão.",
        );
      }
      const target = candidates[0];
      if (!target) break naturalInstallmentCardFlow;
      const materializedResult = await findMaterializedTransactionForCommitment(
        supabase,
        target.id,
      );
      if (!materializedResult.ok) {
        return directResult(
          "query_error",
          "payment",
          "Não consegui localizar a parcela materializada com segurança. Nenhum dado foi alterado.",
        );
      }

      const materialized = materializedResult.row;
      const updated = materialized
        ? await applyTransactionPatch(supabase, userId, materialized.id, {
            payment_method: "credit_card",
            card_id: payment.card_id,
          })
        : await updateCommitment(supabase, target.id, {
            payment_method: "credit_card",
            card_id: payment.card_id,
          });
      if (!updated.ok)
        return directResult(
          "query_error",
          "payment",
          "Não consegui associar o cartão ao parcelamento. Nenhum dado foi alterado.",
        );

      return directResult(
        "edit_transaction_payment",
        "edit",
        `Associei o ${payment.card_name ?? "cartão"} ao parcelamento sem alterar o valor das parcelas.`,
        { commitmentId: target.id, ...(materialized ? { id: materialized.id } : {}) },
      );
    }
  }

  if (!completeNewExpense && (explicitEditSignal || (paymentEdit && !hasInstallmentIntent))) {
    if (parsedAmounts.some((value) => validAmount(value) === null)) {
      return directResult(
        "query_error",
        "validation_error",
        "Não consegui identificar um valor positivo válido para corrigir. Nenhum dado foi alterado.",
      );
    }
    const paymentOnlyEdit = paymentEdit && !explicitEditSignal;
    const amountChange = paymentOnlyEdit ? {} : editAmount(parsedAmounts, folded);
    const categoryMention = findFinancialCategoryInText(normalized);
    const descriptionEditRequested = /\b(?:descri|renomeia)/i.test(folded);
    const categoryEdit =
      (!descriptionEditRequested &&
        !!categoryMention &&
        /\b(?:categoria|troca|trocar|muda|mudar|era)\b/.test(folded)) ||
      (!!categoryMention && /\bfoi\s+de\b/.test(folded));
    let category = categoryEdit ? categoryMention : undefined;
    const description =
      editDescription(normalized) ??
      (descriptionEditRequested ? normalized.match(/\bpara\s+(.+)$/i)?.[1]?.trim() : undefined);
    if (description) category = undefined;
    const referenceCategory =
      descriptionEditRequested || categoryEdit || description ? undefined : categoryMention;
    const occurredAt = dateIntent.kind === "point" ? dateIntent.date : undefined;
    const kind = INCOME_WORDS.test(folded) && !EXPENSE_WORDS.test(folded) ? "income" : "expense";
    const term = editTerm(normalized, category);
    const hasReference =
      !!referenceCategory || !!occurredAt || !!term || amountChange.previous !== undefined;
    console.info(
      "[FIN_ROUTER_WRITE] edit_detect category=" +
        (category ? "present" : "none") +
        " categoryMention=" +
        (categoryMention ? "present" : "none") +
        " description=" +
        (description ? "present" : "none") +
        " reference=" +
        (referenceCategory ? "present" : "none"),
    );
    const latestReference = !hasReference && !occurredAt && parsedAmounts.length <= 1;

    let resolution;
    let editStage = "resolve";
    try {
      if (latestReference) {
        editStage = "latest";
        const latest = (await listRecentTransactions(supabase, 1))[0];
        resolution = latest
          ? { kind: "resolved" as const, row: latest }
          : { kind: "not_found" as const };
      } else {
        resolution = await resolveTransaction(supabase, {
          kind,
          ...(referenceCategory ? { category: referenceCategory } : {}),
          ...(occurredAt ? { occurredAt } : {}),
          ...(amountChange.previous !== undefined ? { amount: amountChange.previous } : {}),
          ...(term ? { descriptionTerm: term } : {}),
        });
      }
    } catch (error) {
      console.error(
        "[FIN_ROUTER_WRITE] intent=edit_transaction stage=" +
          editStage +
          " error=" +
          (error instanceof Error ? error.name : "unknown"),
      );
      return directResult(
        "query_error",
        "error",
        "Não consegui localizar o lançamento com segurança. Nenhum dado foi alterado.",
      );
    }

    if (resolution.kind === "not_found") {
      return directResult(
        "query_error",
        "not_found",
        "Não encontrei um lançamento correspondente para editar. Nenhum dado foi alterado.",
      );
    }
    if (resolution.kind === "ambiguous") {
      const candidates = resolution.rows
        .slice(0, 3)
        .map(
          (row) =>
            (row.description || row.category) +
            " — " +
            money(Number(row.amount)) +
            " — " +
            row.occurred_at,
        )
        .join("; ");
      return directResult(
        "query_error",
        "ambiguous",
        "Encontrei mais de um lançamento correspondente. Informe o valor ou qual deseja alterar: " +
          candidates +
          ".",
      );
    }

    const patch: z.infer<typeof transactionPatchSchema> = {};
    if (amountChange.next !== undefined) patch.amount = amountChange.next;
    if (category) patch.category = category;
    if (description) patch.description = description;
    if (occurredAt) patch.occurred_at = occurredAt;
    if (paymentEdit) {
      const payment = paymentForText(normalized, cards, { resolveContrast: true });
      if ("error" in payment) return directResult("query_error", "payment", payment.error);
      patch.payment_method = payment.payment_method;
      patch.card_id = payment.card_id;
    }
    if (!Object.keys(patch).length) {
      return directResult(
        "query_error",
        "ambiguous",
        "Informe o valor, categoria, descrição ou data que deseja alterar.",
      );
    }

    const validated = transactionPatchSchema.safeParse(patch);
    if (!validated.success) {
      return directResult(
        "query_error",
        "validation_error",
        "Não consegui validar a alteração com segurança. Nenhum dado foi alterado.",
      );
    }

    if (
      validated.data.amount !== undefined &&
      Number(resolution.row.amount) !== validated.data.amount &&
      resolution.row.commitment_id &&
      resolution.row.parceled === true &&
      resolution.row.installment_total
    ) {
      return directResult(
        "query_error",
        "unsupported",
        "Não consigo alterar somente uma parcela de um parcelamento. Nenhum dado foi alterado.",
      );
    }

    editStage = "patch";
    // For materialized purchases the database propagates the payment atomically.
    const result = await applyTransactionPatch(supabase, userId, resolution.row.id, validated.data);
    if (!result.ok) {
      if (result.erro === INSTALLMENT_AMOUNT_EDIT_UNSUPPORTED) {
        return directResult(
          "query_error",
          "unsupported",
          "Não consigo alterar somente uma parcela de um parcelamento. Nenhum dado foi alterado.",
        );
      }
      return directResult(
        "query_error",
        "error",
        "Não consegui atualizar o lançamento com segurança. Nenhum dado foi alterado.",
      );
    }

    const changed = result.alterados;
    if (!changed.length && paymentEdit)
      return directResult(
        "edit_transaction_payment",
        "edit",
        "O lançamento já usa essa forma de pagamento.",
        { id: resolution.row.id },
      );
    const intent: FinancialRouterIntent = changed.some(
      (column) => column === "payment_method" || column === "card_id",
    )
      ? "edit_transaction_payment"
      : changed.length > 1
        ? "edit_transaction_amount"
        : changed[0] === "category"
          ? "edit_transaction_category"
          : changed[0] === "description"
            ? "edit_transaction_description"
            : changed[0] === "occurred_at"
              ? "edit_transaction_date"
              : "edit_transaction_amount";
    const oldValue = result.antes;
    const newValue = result.depois;
    const response =
      changed.length === 1 && changed[0] === "amount"
        ? "Atualizei o valor do seu lançamento de " +
          money(Number(oldValue.amount)) +
          " para " +
          money(Number(newValue.amount)) +
          "."
        : changed.length === 1 && changed[0] === "category"
          ? "Alterei a categoria para " + newValue.category + "."
          : changed.length === 1 && changed[0] === "description"
            ? 'Atualizei a descrição para "' + newValue.description + '".'
            : changed.length === 1 && changed[0] === "occurred_at"
              ? "Atualizei a data para " + formatQueryDate(newValue.occurred_at) + "."
              : "Atualizei o lançamento com sucesso.";
    return directResult(intent, "edit", response, { id: resolution.row.id });
  }

  if (parsedAmounts.length === 0 && isDeterministicExpenseText(normalized)) {
    return directResult("create_expense", "clarification", "Qual foi o valor do gasto?");
  }

  if (installment || parsedInstallment) {
    const total = parsedInstallment?.total ?? Number(installment?.[1]);
    const amount =
      parsedInstallment?.amount ??
      validAmount(Number(installment?.[2]!.replace(/\./g, "").replace(",", ".")));
    const totalAmount = parsedInstallment?.totalAmount ?? amount! * total;
    if (total < 2 || !amount) {
      return { handled: false, skipLLM: false };
    }
    const payment = paymentForText(normalized, cards);
    if ("error" in payment) return directResult("create_installment", "payment", payment.error);
    const dateReferences = folded.match(
      /\b(?:dia\s+\d{1,2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|ontem|hoje|amanha)\b/g,
    );
    if ((dateReferences?.length ?? 0) > 1)
      return directResult(
        "date_error",
        "ambiguous",
        "Há mais de uma data na compra. Informe apenas a data da primeira cobrança do parcelamento.",
      );
    const firstCharge =
      dateIntent.kind === "point"
        ? dateIntent.dayOfMonth &&
          /\b(?:primeira parcela|primeira cobranca|vence|vencimento)\b/.test(folded)
          ? nextDueFromDay(dateIntent.dayOfMonth)
          : dateIntent.date
        : getLocalDateString();
    const input = commitmentInputSchema.safeParse({
      tipo: "installment",
      descricao: cleanInstallmentDescription(normalized),
      categoria: categoryFor(normalized, false),
      valor: amount,
      natureza: "expense",
      total_parcelas: total,
      dia_vencimento: dateIntent.kind === "point" ? dateIntent.dayOfMonth : undefined,
      primeira_cobranca: firstCharge,
      proxima_cobranca: firstCharge,
      parcela_atual: 1,
      valor_total: totalAmount,
      gerar_automaticamente: true,
      payment_method: payment.payment_method,
      card_id: payment.card_id,
    });
    if (!input.success)
      return directResult(
        "query_error",
        "error",
        "Confira os valores e o número de parcelas. Cada parcela deve ter pelo menos um centavo.",
      );

    // A generic installment may already have materialized its first period
    // before the user supplies the card. In that case this is an assignment,
    // not a new purchase and never an amount edit: the commitment owns the
    // total while the transaction owns the installment-sized amount.
    if (
      paymentEdit &&
      !explicitNewExpenseSignal &&
      !("error" in payment) &&
      payment.payment_method === "credit_card"
    ) {
      const candidates = (await listCommitments(supabase)).filter(
        (row) =>
          row.commitment_type === "installment" &&
          !row.card_id &&
          row.installment_total === total &&
          Number(row.installment_total_amount ?? 0) === totalAmount,
      );
      if (candidates.length > 1)
        return directResult(
          "query_error",
          "ambiguous",
          "Encontrei mais de um parcelamento sem cartão. Qual compra você quer alterar?",
        );
      const existing = candidates[0];
      if (existing) {
        const found = await findMaterializedTransactionForCommitment(supabase, existing.id);
        if (!found.ok)
          return directResult(
            "query_error",
            "payment",
            "Não consegui consultar a parcela. Tente novamente.",
          );
        const materialized = found.row;
        const patch = { payment_method: payment.payment_method, card_id: payment.card_id };
        const updated = materialized
          ? await applyTransactionPatch(supabase, userId, materialized.id, patch)
          : await updateCommitment(supabase, existing.id, patch);
        if (!updated.ok)
          return directResult(
            "query_error",
            "payment",
            "Não consegui alterar a forma de pagamento. Nenhum dado foi alterado.",
          );
        return directResult(
          "edit_transaction_payment",
          "edit",
          "Associei o cartão ao parcelamento sem alterar o valor das parcelas.",
          { ...(materialized?.id ? { id: materialized.id } : {}), commitmentId: existing.id },
        );
      }
    }
    const result = await createCommitmentOnce(supabase, userId, input.data, {
      operationId,
      confirmed,
    });
    if (!result.ok) {
      return directResult(
        "create_installment",
        "create",
        "N\u00e3o consegui criar o parcelamento com seguran\u00e7a: " +
          result.erro +
          " Considerei a primeira cobrança em " +
          formatQueryDate(firstCharge) +
          ".",
      );
    }
    return directResult(
      "create_installment",
      "create",
      result.duplicate
        ? "Esse parcelamento de " +
            money(totalAmount) +
            " em " +
            total +
            " parcelas j\u00e1 estava cadastrado."
        : result.parcelaMaterializada
          ? "Criei o parcelamento de " +
            money(totalAmount) +
            " em " +
            total +
            " parcelas e registrei a primeira em " +
            formatQueryDate(firstCharge) +
            "."
          : "Criei o parcelamento de " +
            money(totalAmount) +
            " em " +
            total +
            " parcelas. Primeira cobrança em " +
            formatQueryDate(firstCharge) +
            ".",
      {
        commitmentId: result.compromissoId,
        ...(result.transacaoId ? { id: result.transacaoId } : {}),
      },
    );
  }

  const recurringDay = RECURRING_DAY_PATTERN.exec(folded);
  const recurringAmount = extractFinancialAmount(normalized);
  const explicitIncome = INCOME_WORDS.test(folded);
  if (RECURRING_MARKER.test(folded) && recurringDay && recurringAmount && !explicitIncome) {
    const day = Number(recurringDay[1]);
    if (day < 1 || day > 31) return { handled: false, skipLLM: false };
    const payment = paymentForText(normalized, cards);
    if ("error" in payment) return directResult("create_recurring", "payment", payment.error);
    const input = commitmentInputSchema.safeParse({
      tipo: "recurring",
      descricao: cleanRecurringDescription(normalized),
      categoria: categoryFor(normalized, false),
      valor: validAmount(recurringAmount),
      natureza: "expense",
      frequencia: /\b(semanal|toda semana)\b/i.test(folded) ? "weekly" : "monthly",
      dia_vencimento: day,
      primeira_cobranca:
        dateIntent.kind === "point" && !dateIntent.dayOfMonth ? dateIntent.date : undefined,
      proxima_cobranca:
        dateIntent.kind === "point" && !dateIntent.dayOfMonth ? dateIntent.date : undefined,
      gerar_automaticamente: true,
      payment_method: payment.payment_method,
      card_id: payment.card_id,
    });
    if (!input.success) return { handled: false, skipLLM: false };
    const result = await createCommitmentOnce(supabase, userId, input.data, {
      operationId,
      confirmed,
    });
    if (!result.ok) {
      return directResult(
        "create_recurring",
        "create",
        "N\u00e3o consegui criar a recorr\u00eancia com seguran\u00e7a: " + result.erro,
      );
    }
    return directResult(
      "create_recurring",
      "create",
      result.duplicate
        ? "Essa recorr\u00eancia j\u00e1 estava cadastrada."
        : "Criei a recorr\u00eancia de " +
            money(recurringAmount) +
            " para o dia " +
            day +
            " de cada m\u00eas.",
      { commitmentId: result.compromissoId },
    );
  }

  if (isRecurringCreateSignal(folded) && !explicitIncome) {
    const missing: string[] = [];
    if (!extractFinancialAmount(normalized)) missing.push("o valor");
    if (!RECURRING_DAY_PATTERN.test(folded)) missing.push("o dia do mês");
    return directResult(
      "create_recurring",
      "clarification",
      missing.length === 2
        ? "Qual o valor e em que dia do mês você paga essa recorrência?"
        : `Qual ${missing[0]} da recorrência?`,
    );
  }

  if (parsedAmounts.length !== 1) return { handled: false, skipLLM: false };
  const income = INCOME_WORDS.test(folded) && !EXPENSE_WORDS.test(folded);
  const expense = isDeterministicExpenseText(normalized);
  if (!income && !expense) return { handled: false, skipLLM: false };
  const amount = validAmount(parsedAmounts[0]!);
  if (!amount) return { handled: false, skipLLM: false };
  const kind = income ? "income" : "expense";
  const category = normalizeFinancialCategory(categoryFor(normalized, income));
  const description = cleanDescription(
    normalized,
    income ? "Receita" : "Despesa",
    dateIntent.kind === "point" ? dateIntent.expression : undefined,
  );
  const payment = paymentForText(normalized, cards);
  if ("error" in payment)
    return directResult(
      kind === "income" ? "create_income" : "create_expense",
      "payment",
      payment.error,
    );
  if (
    kind === "expense" &&
    needsPaymentMethodClarification(normalized, {
      paymentMethod: payment.payment_method,
      cardId: payment.card_id,
      cardName: payment.card_name,
      needsCardChoice: false,
      unknownCardName: null,
    })
  ) {
    return directResult(
      "create_expense",
      "payment",
      `Como você pagou os ${money(amount)}? Pode ser Pix, dinheiro, débito ou algum cartão.`,
    );
  }
  if (kind === "income" && payment.payment_method === "credit_card") {
    return directResult(
      "create_income",
      "payment",
      "Receitas não podem ser associadas a cartão de crédito.",
    );
  }
  const result = await createTransaction(supabase, userId, {
    operationId,
    kind,
    amount,
    category,
    description,
    paymentMethod: payment.payment_method,
    cardId: payment.card_id,
    ...(dateIntent.kind === "point" ? { occurredAt: dateIntent.date } : {}),
  });
  if (!result.ok) {
    return directResult(
      kind === "income" ? "create_income" : "create_expense",
      "create",
      "N\u00e3o consegui registrar com seguran\u00e7a: " + result.error,
    );
  }
  const dateSuffix = dateIntent.kind === "point" ? " " + dateIntent.confirmation + "." : ".";
  const paymentSuffix = payment.card_name
    ? " no " + payment.card_name
    : payment.payment_method === "pix"
      ? " via Pix"
      : payment.payment_method === "cash"
        ? " em dinheiro"
        : payment.payment_method === "debit_card"
          ? " no débito"
          : "";
  return directResult(
    kind === "income" ? "create_income" : "create_expense",
    "create",
    (kind === "income" ? "Registrei sua receita" : "Registrei seu gasto") +
      " de " +
      money(amount) +
      " em " +
      category +
      paymentSuffix +
      dateSuffix,
    { id: result.id },
  );
}
