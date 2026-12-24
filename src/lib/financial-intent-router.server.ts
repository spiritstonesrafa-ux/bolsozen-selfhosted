import { findPendingDeleteClarification } from "./zen-delete-clarification";

import { z } from "zod";
import type { AuthedClient } from "@/lib/finance.server";

import { getLocalDateString, shiftCivilDate } from "@/lib/local-date";
import { parseNaturalDate } from "@/lib/date-intent-parser.server";
import {
  analyzeFinancialNumbers,
  extractFinancialAmount,
  hasInvalidMoney,
  mentionsForeignMoney,
  parseFinancialAmount,
  normalizeFinancialText,
} from "@/lib/financial-value-parser.server";
import {
  createCommitment,
  createInstallmentPurchase,
  nextDueFromDay,
  listCommitments,
  commitmentInputSchema,
  updateCommitment,
} from "@/lib/commitments.server";
import {
  applyTransactionPatch,
  findMaterializedTransactionForCommitment,
  INSTALLMENT_AMOUNT_EDIT_UNSUPPORTED,
  listRecentTransactions,
  transactionPatchSchema,
} from "@/lib/transaction-edit.server";
import { resolveTransaction } from "@/lib/financial-transaction-resolver.server";

import {
  findFinancialCategoryInText,
  normalizeFinancialCategory,
} from "@/lib/financial-validation";
import { routeGoalIntent } from "@/lib/financial-goal-intent.server";
import {
  confirmDeleteTransactionById,
  routeDeleteIntent,
} from "@/lib/financial-delete-intent.server";
import { routeRecurringIntent } from "@/lib/financial-recurring-intent.server";
import { routeBudgetIntent } from "@/lib/financial-budget-intent.server";
import { routeAnalyticsIntent } from "@/lib/financial-analytics-intent.server";
import { routeProjectionIntent } from "@/lib/financial-projection-intent.server";
import type { CreditCard } from "@/lib/credit-cards.server";
import {
  needsPaymentMethodClarification,
  resolvePaymentFromText,
} from "@/lib/zen-payment-resolution";
import { createTransaction } from "./transaction-create.server";

import { routeInvoiceIntent } from "@/lib/financial-invoice-intent.server";
import {
  routeSettlementIntent,
  type ConversationMessage,
} from "@/lib/financial-settlement-intent.server";

import {
  type FinancialRouterIntent,
  type FinancialRouterResult,
  MUTATION_WORDS,
  EXPENSE_WORDS,
  INCOME_WORDS,
  REFERENCE_EDIT_WORDS,
  EXPLICIT_NEW_EXPENSE_WORDS,
  TRANSACTION_EDIT_WORDS,
  INSTALLMENT_PATTERN,
  RECURRING_MARKER,
  RECURRING_DAY_PATTERN,
  GOAL_CONTEXT_WORDS,
  GOAL_ACTION_WORDS,
  GOAL_EXISTING_PATTERN,
  parseInstallment,
  fold,
  money,
  cleanRecurringDescription,
  cleanDescription,
  cleanInstallmentDescription,
  categoryFor,
  isRecurringCreateSignal,
  validAmount,
  isDeterministicExpenseText,
  editAmount,
  editDescription,
  editTerm,
  goalTitle,
  goalInputSchema,
  directResult,
} from "./financial-router-text.server";
import {
  periodTotals,
  queryPayment,
  isUnsupportedInstallmentConversion,
  formatQueryDate,
  routeQuery,
} from "./financial-query-router.server";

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
  const normalized = normalizeFinancialText(text)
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
  if (mentionsForeignMoney(text))
    return directResult(
      "query_error",
      "ambiguous",
      "Só registro valores em reais. Qual é o valor em R$?",
    );
  if (hasInvalidMoney(text))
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
    const payment = queryPayment(folded);
    if (
      days < 1 ||
      days > 3660 ||
      !/\b(gasto|gastos|despesas?|gastei|saiu|saldo|recebi|entrou|receitas?)\b/.test(folded) ||
      payment === "ambiguous"
    )
      return directResult(
        "query_error",
        "ambiguous",
        "Pode especificar o período e a categoria da consulta?",
      );
    const end = getLocalDateString();

    const category = findFinancialCategoryInText(folded);
    try {
      const totals = await periodTotals(
        supabase,
        { start: shiftCivilDate(end, 1 - days), end },
        payment?.method,
        category,
      );
      const label =
        " nos últimos " +
        days +
        " dias" +
        (payment ? " " + payment.label : "") +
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
    const hasAmount = extractFinancialAmount(normalized) !== undefined;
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
      "Entendi o lançamento, mas não consegui identificar a data com segurança. Informe a data completa, por exemplo 05/08/2026.",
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
  const { amounts: parsedAmounts, roles } = analyzeFinancialNumbers(normalized);
  const goalIntent =
    GOAL_CONTEXT_WORDS.test(folded) &&
    GOAL_ACTION_WORDS.test(folded) &&
    !GOAL_EXISTING_PATTERN.test(folded);
  if (goalIntent) {
    if (parsedAmounts.length > 1)
      return directResult(
        "create_goal",
        "ambiguous",
        "Qual é o valor da meta? Informe apenas uma quantia.",
      );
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

  if (dateIntent.kind === "period" && !isRecurringCreateSignal(folded)) {
    return directResult(
      "date_error",
      "clarification",
      "Em qual dia ocorreu a movimentação? Reenvie o lançamento com a data exata, por exemplo 05/11/2026.",
    );
  }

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

  if (
    !parsedAmounts.length &&
    !strongExplicitEditSignal &&
    roles.some((role) => role === "quantity" || role === "unknown" || role === "model") &&
    isDeterministicExpenseText(normalized) &&
    !hasInstallmentIntent
  ) {
    return directResult("create_expense", "clarification", "Qual foi o valor do gasto?");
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
      parsedInstallment?.amount ?? validAmount(parseFinancialAmount(installment?.[2] ?? ""));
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

  if (parsedAmounts.length > 1)
    return directResult(
      "query_error",
      "ambiguous",
      "Encontrei mais de um valor. Qual quantia devo registrar?",
    );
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

export {
  type FinancialRouterIntent,
  type FinancialRouterResult,
  TRANSACTION_EDIT_WORDS,
  RECURRING_MARKER,
  RECURRING_DAY_PATTERN,
  parseInstallment,
  fold,
  cleanRecurringDescription,
  cleanDescription,
  cleanInstallmentDescription,
  categoryFor,
  isDeterministicExpenseText,
  editAmount,
  editDescription,
  editTerm,
} from "./financial-router-text.server";
export { queryCategoryCandidate, isFinancialQuery } from "./financial-query-router.server";
