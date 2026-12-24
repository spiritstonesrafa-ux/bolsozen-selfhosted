import type { AuthedClient } from "@/lib/finance.server";
import { parseNaturalDate } from "@/lib/date-intent-parser.server";
import { extractFinancialAmount } from "@/lib/financial-value-parser.server";
import { findFinancialCategoryInText } from "@/lib/financial-validation";
import { findGoalCandidates, type FinancialGoal } from "@/lib/financial-goal-engine.server";
import {
  resolveTransaction,
  resolveLatestTransaction,
  type TransactionResolution,
} from "@/lib/financial-transaction-resolver.server";
import {
  cancelRecurring,
  deleteGoal,
  deleteTransaction,
} from "@/lib/financial-delete-engine.server";
import {
  recurringDisplay,
  resolveRecurring,
  type RecurringResolution,
} from "@/lib/financial-recurring-engine.server";

export type DeleteIntentName = "delete_transaction" | "cancel_recurring" | "delete_goal";
export type DeleteIntentResult = {
  handled: true;
  intent: DeleteIntentName;
  action: "confirm_required" | "confirmed" | "ambiguous" | "not_found" | "error" | "cancelled";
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
};

const DELETE_WORDS =
  /\b(?:apagar|apague|apaga|excluir|exclua|exclui|remover|remova|remove|deletar|delete|deleta)\b/i;
const CONFIRM_WORDS = /^confirmo\s+(?:excluir|cancelar)\s+.+$/i;
const CANCEL_WORDS = /\b(?:cancelar|cancele|cancela|remov[ae]|exclu[ia])\b/i;
const VAGUE_CONFIRMATION = /^\s*(?:sim|ok|pode|isso|beleza)\s*[.!]?\s*$/i;
const TRANSACTION_WORDS =
  /\b(?:gasto|gastos|despesa|despesas|lan[c?]amento|lan[c?]amentos|transa[c?][a?]o|transa[c?][o?]es|receita|receitas|entrada|entradas|compra|compras)\b/i;
const GOAL_WORDS = /\b(?:meta|metas|objetivo|objetivos)\b/i;
const RECURRING_WORDS = /\b(?:recorr[e?]ncia|recorr[e?]ncias|assinatura|assinaturas|conta fixa)\b/i;
const LAST_EXPENSE =
  /\b(?:meu|minha)\s+(?:último|ultimo|última|ultima)\s+(?:gasto|despesa|lançamento|lancamento|compra)\b/iu;
const LAST_INCOME = /\b(?:minha|meu)\s+(?:última|ultima|último|ultimo)\s+(?:receita|entrada)\b/iu;
const KIND_INCOME = /\b(?:receita|receitas|entrada|entradas|sal[a?]rio|renda)\b/i;
const KIND_EXPENSE = /\b(?:gasto|gastos|despesa|despesas|compra|compras)\b/i;
const SAFE_REFERENCE_WORDS =
  /\b(?:meu|minha|meus|minhas|u[?]ltimo|u[?]ltima|gasto|despesa|lan[c?]amento|transa[c?][a?]o|receita|entrada|de|do|da|dos|das|para|pra|o|a|os|as|confirmo|apagar|apague|excluir|exclua|remover|remova|cancelar|cancele|recorr[e?]ncia|assinatura)\b/giu;

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}
function money(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}
function direct(
  intent: DeleteIntentName,
  action: DeleteIntentResult["action"],
  response: string,
  data: DeleteIntentResult["data"] = {},
): DeleteIntentResult {
  return { handled: true, intent, action, response, data, skipLLM: true };
}
function isExplicitConfirmation(text: string): boolean {
  return CONFIRM_WORDS.test(fold(text));
}
function transactionKind(text: string): "expense" | "income" | undefined {
  if (LAST_INCOME.test(text) || KIND_INCOME.test(text)) return "income";
  if (LAST_EXPENSE.test(text) || KIND_EXPENSE.test(text)) return "expense";
  return undefined;
}
function transactionDescription(text: string): string | undefined {
  if (findFinancialCategoryInText(text)) return undefined;
  const withoutAmounts = text.replace(
    /(?:r\$\s*)?(?:\d{1,3}(?:\.\d{3})*|\d+)(?:[.,]\d{1,2})?\s*(?:reais?|rs?)?/gi,
    " ",
  );
  const withoutDates = withoutAmounts.replace(
    /\b(?:hoje|ontem|amanh[?a]|dia\s+\d{1,2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?)\b/gi,
    " ",
  );
  const term = withoutDates
    .replace(SAFE_REFERENCE_WORDS, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return term || undefined;
}
function recurringReference(text: string): string {
  return text
    .replace(/\bconfirmo\b/gi, " ")
    .replace(
      /\b(?:cancelar|cancele|cancela|remover|remova|remov[ae]|excluir|exclua|exclu[ia])\b/gi,
      " ",
    )
    .replace(
      /\b(?:minha|minhas|meu|meus|a|o|as|os|recorr[e?]ncia|recorr[e?]ncias|assinatura|assinaturas|conta|fixa|fixas)\b/gi,
      " ",
    )
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function goalReference(text: string): string {
  return text
    .replace(/\bconfirmo\b/gi, " ")
    .replace(/\b(?:apagar|apague|excluir|exclua|remover|remova|deletar|delete)\b/gi, " ")
    .replace(
      /\b(?:minha|minhas|meu|meus|a|o|as|os|meta|metas|objetivo|objetivos|de|do|da|dos|das)\b/gi,
      " ",
    )
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function transactionResolutionMessage(resolution: TransactionResolution): string | null {
  if (resolution.kind === "not_found")
    return "N\u00e3o encontrei um lan\u00e7amento correspondente.";
  if (resolution.kind === "ambiguous") {
    const items = resolution.rows
      .map(
        (row, index) =>
          `${index + 1}. ${row.description || row.category} \u2014 ${money(Number(row.amount))}`,
      )
      .join("; ");
    return `Encontrei mais de um lan\u00e7amento correspondente: ${items}. Informe o valor ou uma data mais espec\u00edfica.`;
  }
  return null;
}
function recurringResolutionMessage(
  resolution: RecurringResolution,
  reference: string,
): string | null {
  if (resolution.status === "not_found")
    return `N\u00e3o encontrei uma recorr\u00eancia chamada ${reference}.`;
  if (resolution.status === "ambiguous")
    return `Encontrei mais de uma recorr\u00eancia relacionada a ${reference}: ${resolution.rows.map((row, i) => `${i + 1}. ${recurringDisplay(row)}`).join("; ")}. Informe o nome completo.`;
  return null;
}
function goalResolutionMessage(
  resolution: Awaited<ReturnType<typeof findGoalCandidates>>,
  reference: string,
): string | null {
  if (resolution.status === "not_found") return `N\u00e3o encontrei uma meta chamada ${reference}.`;
  if (resolution.status === "error") return "N\u00e3o consegui consultar suas metas agora.";
  if (resolution.status === "ambiguous")
    return `Encontrei mais de uma meta relacionada a ${reference}. Informe o t\u00edtulo completo.`;
  return null;
}

export function classifyDeleteText(text: string): "transaction" | "recurring" | "goal" | "none" {
  if (findFinancialCategoryInText(text)) return "transaction";
  if (TRANSACTION_WORDS.test(text) || LAST_EXPENSE.test(text) || LAST_INCOME.test(text))
    return "transaction";
  if (GOAL_WORDS.test(text)) return "goal";
  if (RECURRING_WORDS.test(text)) return "recurring";
  if (CANCEL_WORDS.test(text)) return "recurring";
  return "none";
}

async function resolveTransactionForDelete(
  supabase: AuthedClient,
  text: string,
): Promise<TransactionResolution> {
  const kind = transactionKind(text);
  if (LAST_EXPENSE.test(text) || LAST_INCOME.test(text))
    return resolveLatestTransaction(supabase, kind);
  const parsedDate = parseNaturalDate(text);
  if (parsedDate.kind === "ambiguous") return { kind: "not_found" };
  const amount = extractFinancialAmount(text);
  const occurredAt = parsedDate.kind === "point" ? parsedDate.date : undefined;
  const category = findFinancialCategoryInText(text);
  const descriptionTerm = transactionDescription(text);
  return resolveTransaction(supabase, {
    ...(kind ? { kind } : {}),
    ...(amount !== undefined ? { amount } : {}),
    ...(occurredAt ? { occurredAt } : {}),
    ...(category ? { category } : {}),
    ...(descriptionTerm ? { descriptionTerm } : {}),
  });
}

async function transactionIntent(
  text: string,
  supabase: AuthedClient,
): Promise<DeleteIntentResult> {
  const resolution = await resolveTransactionForDelete(supabase, text);
  const failure = transactionResolutionMessage(resolution);
  if (failure)
    return direct(
      "delete_transaction",
      resolution.kind === "ambiguous" ? "ambiguous" : "not_found",
      failure,
    );
  if (resolution.kind !== "resolved")
    return direct(
      "delete_transaction",
      "not_found",
      "N\u00e3o encontrei um lan\u00e7amento correspondente.",
    );
  const row = resolution.row;
  const summary = `${row.description || row.category} \u2014 ${money(Number(row.amount))} \u2014 ${row.occurred_at}`;
  const phrase = `Confirmo excluir ${row.kind === "income" ? "a receita" : "o gasto"} de ${row.category} de ${money(Number(row.amount))}`;
  return direct(
    "delete_transaction",
    "confirm_required",
    `Encontrei este lançamento: ${summary}. A exclusão é permanente. Para confirmar, diga: "${phrase}."`,
    {
      id: row.id,
      ...(row.row_version ? { deleteVersion: row.row_version } : {}),
      deletePhrase: phrase,
      deleteDate: row.occurred_at,
    },
  );
}

export async function confirmDeleteTransactionById(
  supabase: AuthedClient,
  transactionId: string,
  version: string,
): Promise<DeleteIntentResult> {
  const { data, error } = await deleteTransaction(supabase, transactionId, version);
  if (error)
    return direct(
      "delete_transaction",
      "error",
      "Não consegui concluir a exclusão. Nenhum dado foi confirmado como removido.",
    );
  if (!data)
    return direct(
      "delete_transaction",
      "not_found",
      "O lançamento mudou ou não está mais disponível. Peça a exclusão novamente.",
    );
  return direct(
    "delete_transaction",
    "confirmed",
    `Excluí ${data.kind === "income" ? "a receita" : "o gasto"} de ${data.category} de ${money(Number(data.amount))}.`,
    { id: data.id },
  );
}

async function recurringIntent(
  text: string,
  supabase: AuthedClient,
  confirmedId?: string,
): Promise<DeleteIntentResult> {
  const reference = recurringReference(text);
  const resolution = await resolveRecurring(supabase, reference);
  const failure = recurringResolutionMessage(resolution, reference);
  if (failure)
    return direct(
      "cancel_recurring",
      resolution.status === "ambiguous" ? "ambiguous" : "not_found",
      failure,
    );
  if (resolution.status !== "resolved")
    return direct("cancel_recurring", "not_found", "N\u00e3o encontrei essa recorr\u00eancia.");
  const row = resolution.row;
  if (confirmedId !== row.id) {
    const due = row.due_day ? `, vencimento dia ${row.due_day}` : "";
    return direct(
      "cancel_recurring",
      "confirm_required",
      `Voc\u00ea quer cancelar a recorr\u00eancia ${row.description} de ${money(Number(row.amount))}${due}? As transa\u00e7\u00f5es j\u00e1 registradas no Hist\u00f3rico ser\u00e3o mantidas. Para confirmar, diga: "Confirmo cancelar ${row.description}."`,
      { commitmentId: row.id, deletePhrase: "Confirmo cancelar " + row.description },
    );
  }
  const result = await cancelRecurring(supabase, row);
  if (result.status === "error")
    return direct(
      "cancel_recurring",
      "error",
      "N\u00e3o consegui concluir o cancelamento. Nenhum dado foi confirmado como removido.",
    );
  if (result.status === "not_found")
    return direct(
      "cancel_recurring",
      "not_found",
      "A recorr\u00eancia mudou ou n\u00e3o est\u00e1 mais dispon\u00edvel. Pe\u00e7a o cancelamento novamente.",
    );
  return direct(
    "cancel_recurring",
    "confirmed",
    `Cancelei a recorr\u00eancia ${row.description}. As transa\u00e7\u00f5es anteriores foram mantidas.`,
    { commitmentId: result.id },
  );
}

async function goalIntent(
  text: string,
  supabase: AuthedClient,
  userId: string,
  confirmedId?: string,
): Promise<DeleteIntentResult> {
  const reference = goalReference(text);
  const resolution = await findGoalCandidates(supabase, userId, reference);
  const failure = goalResolutionMessage(resolution, reference);
  if (failure)
    return direct(
      "delete_goal",
      resolution.status === "ambiguous" ? "ambiguous" : "not_found",
      failure,
    );
  if (resolution.status !== "resolved")
    return direct("delete_goal", "not_found", "N\u00e3o encontrei essa meta.");
  const goal = resolution.goal;
  if (confirmedId !== goal.id)
    return direct(
      "delete_goal",
      "confirm_required",
      `Encontrei a meta ${goal.title} de ${money(goal.target_amount)}. A exclus\u00e3o \u00e9 permanente. Para confirmar, diga: "Confirmo excluir a meta ${goal.title}."`,
      { goalId: goal.id, deletePhrase: "Confirmo excluir a meta " + goal.title },
    );
  const result = await deleteGoal(supabase, goal);
  if (result.status === "error")
    return direct(
      "delete_goal",
      "error",
      "N\u00e3o consegui concluir a exclus\u00e3o da meta. Nenhum dado foi confirmado como removido.",
    );
  if (result.status === "not_found")
    return direct(
      "delete_goal",
      "not_found",
      "A meta mudou ou n\u00e3o est\u00e1 mais dispon\u00edvel. Pe\u00e7a a exclus\u00e3o novamente.",
    );
  return direct("delete_goal", "confirmed", `Exclu\u00ed a meta ${goal.title}.`, {
    goalId: result.id,
  });
}

export async function routeDeleteIntent({
  text,
  supabase,
  userId,
  conversation = [],
}: {
  text: string;
  supabase: AuthedClient;
  userId: string;
  conversation?: Array<{ role: string; text: string; metadata?: unknown }>;
}): Promise<DeleteIntentResult | null> {
  const folded = fold(text);
  if (
    /\b(?:nao|nunca|jamais|nem)\b/.test(folded) &&
    (DELETE_WORDS.test(folded) || CANCEL_WORDS.test(folded))
  )
    return direct("delete_transaction", "cancelled", "Tudo bem, não excluí nada.");
  if (VAGUE_CONFIRMATION.test(text)) {
    return null;
  }
  const classification = classifyDeleteText(text);
  if (!isExplicitConfirmation(text) && !DELETE_WORDS.test(folded) && !CANCEL_WORDS.test(folded))
    return null;
  if (classification === "transaction") return transactionIntent(text, supabase);
  const last = conversation.at(-1);
  const previous = last?.role === "user" && last.text.trim() === text ? conversation.at(-2) : last;
  const meta =
    previous?.role === "assistant"
      ? (previous.metadata as Record<string, unknown> | undefined)
      : undefined;
  const confirmedId =
    isExplicitConfirmation(text) &&
    typeof meta?.["deletePhrase"] === "string" &&
    fold(meta["deletePhrase"]) === folded.replace(/[.!]$/, "") &&
    typeof meta["expiresAt"] === "number" &&
    meta["expiresAt"] > Date.now() &&
    typeof meta["deleteTargetId"] === "string"
      ? meta["deleteTargetId"]
      : undefined;
  if (classification === "goal") return goalIntent(text, supabase, userId, confirmedId);
  if (classification === "recurring") return recurringIntent(text, supabase, confirmedId);
  return null;
}
