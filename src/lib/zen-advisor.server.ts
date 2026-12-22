import { readAllById } from "./read-pages.server";
import type { AuthedClient } from "@/lib/finance.server";
import { monthRange, previousMonthRange } from "@/lib/finance.server";
import { commitmentsSummary } from "@/lib/commitments.server";
import { listInstallments, monthTotals } from "@/lib/transaction-edit.server";

/**
 * Zen Advisor — camada de inteligência SOMENTE LEITURA.
 * Nenhuma função deste módulo grava, altera ou remove dados.
 */

function daysLeftInMonth(): number {
  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return Math.max(1, last - now.getDate() + 1);
}

async function rangeTotals(supabase: AuthedClient, start: string, end: string) {
  const rows = await readAllById((after) => {
    const q = supabase
      .from("transactions")
      .select("id,kind,amount,category", { count: "exact" })
      .gte("occurred_at", start)
      .lte("occurred_at", end)
      .order("id")
      .limit(1000);
    return after ? q.gt("id", after) : q;
  });
  const income = rows.filter((r) => r.kind === "income").reduce((s, r) => s + Number(r.amount), 0);
  const expense = rows
    .filter((r) => r.kind === "expense")
    .reduce((s, r) => s + Number(r.amount), 0);

  const byCategory: Record<string, number> = {};
  for (const row of rows) {
    if (row.kind !== "expense") continue;
    byCategory[row.category] = (byCategory[row.category] ?? 0) + Number(row.amount);
  }

  return { income, expense, balance: income - expense, byCategory };
}

/** Compromisso mensal com parcelas ainda em aberto. */
export async function installmentLoad(supabase: AuthedClient) {
  const rows = await listInstallments(supabase);
  const ativas = rows.filter((r) => r.parcelas_restantes > 0);
  return {
    compras_ativas: ativas,
    total_compras_ativas: ativas.length,
    comprometimento_mensal: ativas.reduce((s, r) => s + r.valor_parcela, 0),
    valor_restante_total: ativas.reduce((s, r) => s + r.valor_restante, 0),
    maior_parcela: ativas.reduce((max, r) => (r.valor_parcela > max ? r.valor_parcela : max), 0),
    meses_ate_quitar: ativas.reduce(
      (max, r) => (r.parcelas_restantes > max ? r.parcelas_restantes : max),
      0,
    ),
  };
}

/** Panorama financeiro do mês atual, com sobra estimada e metas. */
function advisorGoals(supabase: AuthedClient) {
  return readAllById((after) => {
    const q = supabase
      .from("goals")
      .select("id,title,target_amount,saved_amount,completed", { count: "exact" })
      .order("id")
      .limit(1000);
    return after ? q.gt("id", after) : q;
  });
}
export async function financialSnapshot(supabase: AuthedClient) {
  const [totals, load, compromissos, goalsRes] = await Promise.all([
    monthTotals(supabase),
    installmentLoad(supabase),
    commitmentsSummary(supabase),
    advisorGoals(supabase),
  ]);

  const categorias = [...totals.byCategory.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([nome, valor]) => ({ categoria: nome, valor }));

  const percentualGasto = totals.income > 0 ? (totals.expense / totals.income) * 100 : null;
  const sobraEstimada = totals.income - totals.expense;
  const comprometidoProximoMes = compromissos.comprometimento_mensal_total;

  return {
    mes: monthRange(),
    receitas: totals.income,
    despesas: totals.expense,
    saldo: totals.balance,
    percentual_das_receitas_gasto: percentualGasto,
    sobra_estimada_do_mes: sobraEstimada,
    media_diaria_de_gastos: totals.expense / new Date().getDate(),
    dias_restantes_no_mes: daysLeftInMonth(),
    disponivel_por_dia_ate_o_fim_do_mes: sobraEstimada > 0 ? sobraEstimada / daysLeftInMonth() : 0,
    maior_categoria: categorias[0] ?? null,
    categorias,
    parcelamentos: load,
    compromissos,
    comprometido_no_proximo_mes: comprometidoProximoMes,
    sobra_apos_gastos_fixos: totals.income - comprometidoProximoMes,

    metas: goalsRes.map((g) => ({
      id: g.id,
      titulo: g.title,
      alvo: Number(g.target_amount),
      guardado: Number(g.saved_amount),
      falta: Math.max(0, Number(g.target_amount) - Number(g.saved_amount)),
      concluida: g.completed,
      progresso_percentual:
        Number(g.target_amount) > 0 ? (Number(g.saved_amount) / Number(g.target_amount)) * 100 : 0,
    })),
  };
}

/** Compara o mês atual com o mês anterior, por totais e por categoria. */
export async function compareMonths(supabase: AuthedClient) {
  const atual = monthRange();
  const anterior = previousMonthRange();
  const [a, b] = await Promise.all([
    rangeTotals(supabase, atual.start, atual.end),
    rangeTotals(supabase, anterior.start, anterior.end),
  ]);

  const nomes = new Set([...Object.keys(a.byCategory), ...Object.keys(b.byCategory)]);
  const categorias = [...nomes]
    .map((nome) => {
      const agora = a.byCategory[nome] ?? 0;
      const antes = b.byCategory[nome] ?? 0;
      return {
        categoria: nome,
        mes_atual: agora,
        mes_anterior: antes,
        diferenca: agora - antes,
        variacao_percentual: antes > 0 ? ((agora - antes) / antes) * 100 : null,
      };
    })
    .sort((x, y) => y.diferenca - x.diferenca);

  return {
    mes_atual: { receitas: a.income, despesas: a.expense, saldo: a.balance },
    mes_anterior: { receitas: b.income, despesas: b.expense, saldo: b.balance },
    diferenca_despesas: a.expense - b.expense,
    diferenca_economia: a.balance - b.balance,
    categoria_que_mais_cresceu: categorias[0] ?? null,
    categorias,
  };
}

/**
 * Simulação de compra — não grava nada. Apenas calcula o impacto.
 */
export async function simulatePurchase(
  supabase: AuthedClient,
  input: { valor_total: number; parcelas?: number | undefined; descricao?: string | undefined },
) {
  const snapshot = await financialSnapshot(supabase);
  const parcelas = input.parcelas && input.parcelas > 1 ? input.parcelas : 1;
  const valorParcela = input.valor_total / parcelas;
  const comprometimentoAtual = snapshot.parcelamentos.comprometimento_mensal;
  const comprometimentoNovo = comprometimentoAtual + (parcelas > 1 ? valorParcela : 0);
  const sobra = snapshot.sobra_estimada_do_mes;

  return {
    simulacao: true,
    nada_foi_registrado: true,
    descricao: input.descricao ?? null,
    valor_total: input.valor_total,
    parcelas,
    valor_parcela: valorParcela,
    comprometimento_mensal_atual: comprometimentoAtual,
    comprometimento_mensal_com_a_compra: comprometimentoNovo,
    sobra_estimada_do_mes: sobra,
    sobra_estimada_apos_a_compra: sobra - (parcelas > 1 ? valorParcela : input.valor_total),
    percentual_da_receita_comprometido:
      snapshot.receitas > 0 ? (comprometimentoNovo / snapshot.receitas) * 100 : null,
    receitas_do_mes: snapshot.receitas,
    despesas_do_mes: snapshot.despesas,
    saldo_do_mes: snapshot.saldo,
  };
}

/** Projeção: em quantos meses a meta é atingida guardando X por mês. */
export async function projectGoal(
  supabase: AuthedClient,
  input: { valor_mensal: number; meta_id?: string | undefined; termo?: string | undefined },
) {
  const goals = await advisorGoals(supabase);
  const term = input.termo?.toLowerCase().trim();
  const matches = goals.filter((g) => g.title.toLowerCase().includes(term ?? ""));
  const exact = matches.filter((g) => g.title.toLowerCase().trim() === term);
  const candidates = exact.length ? exact : matches;
  if (!input.meta_id && term && candidates.length > 1)
    return { ok: false, erro: "Há mais de uma meta. Especifique o nome." };
  const alvo = input.meta_id
    ? goals.find((g) => g.id === input.meta_id)
    : term
      ? candidates[0]
      : (goals.find((g) => !g.completed) ?? goals[0]);
  if (!alvo) return { ok: false, erro: "Nenhuma meta cadastrada" };

  const falta = Math.max(0, Number(alvo.target_amount) - Number(alvo.saved_amount));
  const meses = input.valor_mensal > 0 ? Math.ceil(falta / input.valor_mensal) : null;

  return {
    ok: true,
    meta: alvo.title,
    alvo: Number(alvo.target_amount),
    guardado: Number(alvo.saved_amount),
    falta,
    valor_mensal: input.valor_mensal,
    meses_estimados: falta === 0 ? 0 : meses,
    outras_metas: goals.filter((g) => g.id !== alvo.id).map((g) => g.title),
  };
}
