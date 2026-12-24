import { readAllById } from "./read-pages.server";

import type { AuthedClient } from "@/lib/finance.server";

import { getLocalDateString, localMonthRange, shiftCivilDate } from "@/lib/local-date";
import { type NaturalDateResult } from "@/lib/date-intent-parser.server";

import {
  dueToday,
  frequencyLabel,
  installmentAmountFor,
  serializeCommitment,
  listCommitments,
  monthlyEquivalent,
} from "@/lib/commitments.server";

import {
  categoryTotal,
  expenseCategoryBreakdown,
  largestExpense,
  type FinancialQueryPeriod,
} from "@/lib/financial-query-engine.server";
import { findFinancialCategoryInText } from "@/lib/financial-validation";
import {
  fold,
  type FinancialRouterResult,
  money,
  isRecurringCreateSignal,
  directResult,
} from "./financial-router-text.server";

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

export async function periodTotals(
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
const paymentFilters = [
  { pattern: /\bpix\b/, method: "pix", label: "via Pix" },
  { pattern: /\b(?:dinheiro|especie)\b/, method: "cash", label: "em dinheiro" },
  { pattern: /\bdebito\b/, method: "debit_card", label: "no débito" },
  { pattern: /\bcredito\b/, method: "credit_card", label: "no crédito" },
];

export function queryPayment(folded: string) {
  const matches = paymentFilters.filter(({ pattern }) => pattern.test(folded));
  if (matches.length > 1 || (!matches.length && /\bcartao\b/.test(folded))) return "ambiguous";
  return matches[0];
}

function queryPeriod(dateIntent: NaturalDateResult, today: string): FinancialQueryPeriod {
  if (dateIntent.kind === "point") {
    return { start: dateIntent.date, end: dateIntent.date, label: dateIntent.expression };
  }
  const period =
    dateIntent.kind === "period" ? dateIntent.period : { ...localMonthRange(), label: "este mês" };
  // Only a period that has started can have realized expenses. Entirely
  // future periods are reported explicitly as scheduled below.
  return period.start <= today && today < period.end ? { ...period, end: today } : period;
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

export function isUnsupportedInstallmentConversion(folded: string): boolean {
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

export function formatQueryDate(value: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(
    new Date(value + "T12:00:00Z"),
  );
}
export async function routeQuery(
  folded: string,
  supabase: AuthedClient,
  dateIntent: NaturalDateResult,
): Promise<FinancialRouterResult | null> {
  const today = getLocalDateString();
  const period = queryPeriod(dateIntent, today);
  const payment = queryPayment(folded);
  const future = period.start > today;
  const querySignal = isFinancialQuery(folded);
  const category = findFinancialCategoryInText(folded);
  const incomeQuery = /\b(recebi|entrou|receita|receitas|ganhei)\b/.test(folded);
  const expenseQuery = /\b(gastei|gasto|gastos|despesa|despesas|saiu)\b/.test(folded);

  const balanceQuery = /\bsaldo\b/.test(folded);
  if (payment === "ambiguous" && querySignal && (incomeQuery || expenseQuery || balanceQuery))
    return directResult(
      "query_error",
      "ambiguous",
      "Qual forma de pagamento devo consultar? Escolha Pix, dinheiro, débito ou crédito.",
    );
  const filter = payment === "ambiguous" ? undefined : payment;
  if (filter) period.payment = filter.method;
  const label = period.label + (filter ? " " + filter.label : "");
  const when = dateIntent.kind === "point" ? formatQueryDate(dateIntent.date) : period.label;
  const scope = when + (filter ? " " + filter.label : "");
  const preposition = /^(este|esta|neste|nesta|hoje|ontem|anteontem)\b/i.test(scope) ? "" : "em ";
  const timeLabel = preposition + scope;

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
    if (future)
      return directResult(
        intent,
        "query",
        "Total agendado de " +
          (incomeQuery ? "receitas" : "despesas") +
          " em " +
          category +
          " para " +
          label +
          " é " +
          money(result.total) +
          ".",
      );
    return directResult(
      intent,
      "query",
      result.count
        ? `Você ${kindLabel} ${money(result.total)} ${noun} ${category} ${timeLabel}, em ${result.count} lançamento${result.count === 1 ? "" : "s"}.`
        : `Você não teve ${incomeQuery && !expenseQuery ? "receitas" : "gastos"} de ${category} ${timeLabel}.`,
    );
  }

  if (querySignal && (expenseQuery || incomeQuery) && !category) {
    // Remove the parsed date and payment clause before looking for unknown
    // categories. Otherwise "em janeiro de 2027" and "em dinheiro" look like names.
    const withoutDate = dateIntent.expression
      ? folded.replace(fold(dateIntent.expression), " ")
      : folded;
    const candidate = queryCategoryCandidate(
      withoutDate
        .replace(
          /\b(?:em|no|com|via|pelo)\s+(?:cartao\s+de\s+)?(?:pix|dinheiro|especie|debito|credito)\b/g,
          " ",
        )
        .replace(/\s+([?!.])/g, "$1")
        .trim(),
    );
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

  if (future && querySignal && (incomeQuery || expenseQuery || balanceQuery)) {
    const totals = await periodTotals(supabase, period, period.payment, category);
    if (balanceQuery)
      return directResult(
        "query_balance",
        "query",
        "Saldo agendado para " + label + " de " + money(totals.balance) + ".",
      );
    return directResult(
      incomeQuery ? "query_income" : "query_expense",
      "query",
      (incomeQuery ? "Receitas agendadas para " : "Despesas agendadas para ") +
        label +
        " somam " +
        money(incomeQuery ? totals.income : totals.expense) +
        ".",
    );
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
    /\b(quanto|qual)\b.*\b(gastei|gastos?|saiu|entrou|recebi|ganhei|saldo|despesas?|receitas?)\b/.test(
      folded,
    ) &&
    (dateIntent.kind === "period" || dateIntent.kind === "point" || !!filter);
  if (periodQuery || /\b(saldo|entrou|saiu|receitas?|despesas?)\b.*\bmes\b/.test(folded)) {
    const totals = await periodTotals(supabase, period, period.payment, category);

    if (balanceQuery) {
      return directResult(
        "query_balance",
        "query",
        "Saldo de " +
          scope +
          ": " +
          money(totals.balance) +
          ". Entraram " +
          money(totals.income) +
          " e saíram " +
          money(totals.expense) +
          ".",
      );
    }
    return incomeQuery
      ? directResult(
          "query_income",
          "query",
          "Entraram " + money(totals.income) + " " + timeLabel + ".",
        )
      : directResult(
          "query_expense",
          "query",
          "Você gastou " + money(totals.expense) + " " + timeLabel + ".",
        );
  }

  return null;
}
