import { adjustGoalBalance } from "@/lib/financial-goal-engine.server";

import { tool } from "ai";
import { z } from "zod";

import { monthRange } from "@/lib/finance.server";

import { validateTransactionPayment } from "@/lib/transaction-payment.server";
import { financialCategorySchema } from "@/lib/financial-validation";
import {
  getCardBudgetSummary,
  getCardCategorySpend,
  getCardSpendByMonth,
  rankCardsBySpend,
} from "@/lib/card-budget-engine.server";
import { getLocalDateString } from "@/lib/local-date";
import { createTransaction } from "@/lib/transaction-create.server";
import {
  applyTransactionPatch,
  listInstallments,
  monthTotals,
  searchTransactions,
  transactionPatchSchema,
} from "@/lib/transaction-edit.server";
import {
  chargeCommitment,
  commitmentInputSchema,
  commitmentPatchSchema,
  commitmentsSummary,
  createCommitment,
  createInstallmentPurchase,
  listCommitments,
  serializeCommitment,
  updateCommitment,
} from "@/lib/commitments.server";
import {
  compareMonths,
  financialSnapshot,
  installmentLoad,
  projectGoal,
  simulatePurchase,
} from "@/lib/zen-advisor.server";

import type { AuthedClient } from "./finance.server";
import type { CreditCard } from "./credit-cards.server";
export function createChatTools(
  supabase: AuthedClient,
  user: { id: string },
  activeCards: CreditCard[],
  operationId: string,
) {
  let purchaseIndex = 0;
  let goalIndex = 0;
  const purchaseKey = () => operationId + ":purchase:" + ++purchaseIndex;
  return {
    registrar_transacao: tool({
      description:
        "Registra uma receita ou despesa da pessoa. Suporta compras parceladas: amount é sempre o valor da parcela.",
      inputSchema: z.object({
        kind: z.enum(["income", "expense"]),
        amount: z.number().positive(),
        category: z.string(),
        description: z.string(),
        occurred_at: z.string().optional(),
        parceled: z.boolean().optional().describe("true quando a compra é parcelada"),
        installment_number: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Número da parcela atual, 1 quando não informado"),
        installment_total: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Quantidade total de parcelas"),
        installment_total_amount: z
          .number()
          .positive()
          .optional()
          .describe("Valor total estimado da compra"),
        payment_method: z.enum(["pix", "cash", "debit_card", "credit_card"]).nullable().optional(),
        card_id: z.guid().nullable().optional().describe("ID interno do cartão"),
      }),
      execute: async (input) => {
        const category = financialCategorySchema.safeParse(input.category);
        if (!category.success) return { ok: false, erro: "Categoria inválida." };
        let payment;
        try {
          payment = await validateTransactionPayment(supabase, user.id, {
            kind: input.kind,
            paymentMethod: input.payment_method ?? null,
            cardId: input.card_id ?? null,
          });
        } catch {
          return {
            ok: false,
            erro: "A forma de pagamento ou cartão não pôde ser validada.",
          };
        }
        const parceled = input.parceled === true || Boolean(input.installment_total);
        const total = parceled ? (input.installment_total ?? null) : null;
        const current = parceled ? (input.installment_number ?? 1) : null;
        const totalAmount = parceled
          ? (input.installment_total_amount ?? (total ? input.amount * total : null))
          : null;

        if (parceled) {
          if (input.kind !== "expense" || !total || !totalAmount) {
            return { ok: false, erro: "Compra parcelada inválida." };
          }
          const chargeDate = input.occurred_at ?? getLocalDateString();
          const commitmentInput = commitmentInputSchema.safeParse({
            tipo: "installment",
            descricao: input.description,
            categoria: category.data,
            valor: input.amount,
            natureza: "expense",
            primeira_cobranca: chargeDate,
            proxima_cobranca: chargeDate,
            total_parcelas: total,
            parcela_atual: current ?? 1,
            valor_total: totalAmount,
            gerar_automaticamente: true,
            payment_method: payment.paymentMethod ?? null,
            card_id: payment.cardId ?? null,
          });
          if (!commitmentInput.success) {
            return { ok: false, erro: "Os dados do parcelamento são inválidos." };
          }
          const installmentResult = await createInstallmentPurchase(
            supabase,
            user.id,
            commitmentInput.data,
            { operationId: purchaseKey() },
          );
          if (!installmentResult.ok) {
            return { ok: false, erro: installmentResult.erro };
          }
          return {
            ok: true,
            id: installmentResult.transacao_id,
            commitmentId: installmentResult.compromissoId,
            duplicate: installmentResult.duplicate,
            registrado: input,
            parcelado: true,
            parcela_atual: installmentResult.parcela_atual,
            total_parcelas: installmentResult.total_parcelas,
            parcela_materializada: installmentResult.parcela_materializada,
            valor_total_compra: totalAmount,
          };
        }

        const created = await createTransaction(supabase, user.id, {
          operationId: purchaseKey(),
          kind: input.kind,
          amount: input.amount,
          category: category.data,
          description: input.description,
          occurredAt: input.occurred_at ?? getLocalDateString(),
          paymentMethod: payment.paymentMethod ?? null,
          cardId: payment.cardId ?? null,
        });
        if (!created.ok) return { ok: false, erro: created.error };
        const totals = await monthTotals(supabase);
        return {
          ok: true,
          id: created?.id,
          registrado: input,
          parcelado: parceled,
          parcela_atual: current,
          total_parcelas: total,
          valor_total_compra: totalAmount,
          parcelas_restantes: total && current ? Math.max(0, total - current) : null,
          saldo_do_mes: totals.balance,
        };
      },
    }),
    buscar_lancamentos: tool({
      description:
        "Busca lançamentos existentes por um termo (descrição ou categoria) para identificar qual editar. Use antes de editar quando a pessoa citar algo específico.",
      inputSchema: z.object({
        termo: z.string().describe("Palavra citada pela pessoa, ex: pizza, Mercado Livre"),
        limite: z.number().int().min(1).max(10).optional(),
      }),
      execute: async (input) => {
        const rows = await searchTransactions(supabase, input.termo, input.limite ?? 5);
        return {
          ok: true,
          total: rows.length,
          lancamentos: rows.map((row) => ({
            id: row.id,
            descricao: row.description,
            categoria: row.category,
            valor: Number(row.amount),
            data: row.occurred_at,
            tipo: row.kind,
            parcelado: row.parceled ?? false,
            parcela_atual: row.installment_number,
            total_parcelas: row.installment_total,
          })),
        };
      },
    }),
    consultar_parcelas: tool({
      description:
        "Lista as compras parceladas com parcelas restantes, valor restante e valor total. Use para perguntas sobre parcelamentos.",
      inputSchema: z.object({
        termo: z.string().optional().describe("Opcional: nome da compra citada, ex: notebook, TV"),
      }),
      execute: async (input) => {
        const rows = await listInstallments(supabase, input.termo);
        const mensal = rows
          .filter((r) => r.parcelas_restantes > 0)
          .reduce((s, r) => s + r.valor_parcela, 0);
        return {
          ok: true,
          total: rows.length,
          compras: rows,
          valor_mensal_em_parcelas: mensal,
        };
      },
    }),
    editar_transacao: tool({
      description:
        "Edita um lançamento existente preservando o id. Envie apenas os campos que mudaram.",
      inputSchema: z.object({
        id: z.string().describe("Id do lançamento existente"),
        alteracoes: transactionPatchSchema,
      }),
      execute: async (input) => {
        const result = await applyTransactionPatch(supabase, user.id, input.id, input.alteracoes);
        if (!result.ok) return result;
        const totals = await monthTotals(supabase);
        return {
          ok: true,
          alterados: result.alterados,
          antes: {
            descricao: result.antes.description,
            categoria: result.antes.category,
            valor: Number(result.antes.amount),
            data: result.antes.occurred_at,
          },
          depois: {
            descricao: result.depois.description,
            categoria: result.depois.category,
            valor: Number(result.depois.amount),
            data: result.depois.occurred_at,
          },
          saldo_do_mes: totals.balance,
          receitas_do_mes: totals.income,
          despesas_do_mes: totals.expense,
        };
      },
    }),
    simular_compra: tool({
      description:
        "SIMULAÇÃO somente leitura: calcula o impacto de uma compra (à vista ou parcelada) no comprometimento mensal e na sobra do mês. Não registra nada.",
      inputSchema: z.object({
        valor_total: z.number().positive(),
        parcelas: z.number().int().positive().optional(),
        descricao: z.string().optional(),
      }),
      execute: async (input) => simulatePurchase(supabase, input),
    }),
    analisar_financas: tool({
      description:
        "Panorama financeiro somente leitura: receitas, despesas, saldo, sobra do mês, média diária, categorias, parcelamentos e metas.",
      inputSchema: z.object({}),
      execute: async () => financialSnapshot(supabase),
    }),
    comparar_meses: tool({
      description:
        "Compara o mês atual com o mês anterior (receitas, despesas, economia e variação por categoria). Somente leitura.",
      inputSchema: z.object({}),
      execute: async () => compareMonths(supabase),
    }),
    resumo_parcelamentos: tool({
      description:
        "Resumo dos parcelamentos ativos: comprometimento mensal, valor restante total e meses até quitar tudo.",
      inputSchema: z.object({}),
      execute: async () => installmentLoad(supabase),
    }),
    consultar_orcamento_cartao: tool({
      description:
        "Consulta somente leitura do orçamento e gasto mensal dos cartões cadastrados. Não cria nem altera orçamento.",
      inputSchema: z.object({ card_name: z.string().optional() }),
      execute: async (input) => {
        const summaries = await getCardBudgetSummary(supabase, user.id, monthRange().start);
        const wanted = input.card_name?.trim().toLocaleLowerCase("pt-BR");
        const filtered = wanted
          ? summaries.filter((summary) => summary.cardName.toLocaleLowerCase("pt-BR") === wanted)
          : summaries;
        return {
          ok: true,
          somente_leitura: true,
          cartoes: filtered.map((summary) => ({
            cartao: summary.cardName,
            limite_orcamento: summary.limitAmount,
            gasto: summary.spentAmount,
            restante: summary.remainingAmount,
            acima_do_orcamento: summary.overAmount,
          })),
        };
      },
    }),
    ranking_cartoes: tool({
      description: "Consulta somente leitura quais cartões tiveram mais gastos no mês atual.",
      inputSchema: z.object({}),
      execute: async () => ({
        ok: true,
        cartoes: await rankCardsBySpend(supabase, user.id, monthRange().start),
      }),
    }),
    consultar_uso_cartao: tool({
      description: "Consulta somente leitura quanto foi gasto em cada cartão no mês atual.",
      inputSchema: z.object({ card_name: z.string().optional() }),
      execute: async (input) => {
        const rows = await getCardSpendByMonth(supabase, user.id, monthRange().start);
        const wanted = input.card_name?.trim().toLocaleLowerCase("pt-BR");
        return {
          ok: true,
          cartoes: rows.filter(
            (row) => !wanted || row.cardName.toLocaleLowerCase("pt-BR") === wanted,
          ),
          somente_leitura: true,
        };
      },
    }),
    consultar_gasto_categoria_cartao: tool({
      description: "Consulta somente leitura o gasto de uma categoria em um cartão no mês atual.",
      inputSchema: z.object({ card_name: z.string(), category: z.string() }),
      execute: async (input) => {
        const cards = activeCards.filter(
          (card) =>
            card.name.toLocaleLowerCase("pt-BR") ===
            input.card_name.trim().toLocaleLowerCase("pt-BR"),
        );
        if (cards.length !== 1)
          return { ok: false, erro: "Cartão não encontrado entre os cartões ativos." };
        const category = financialCategorySchema.safeParse(input.category);
        if (!category.success) return { ok: false, erro: "Categoria inválida." };
        const gasto = await getCardCategorySpend(
          supabase,
          user.id,
          cards[0]!.id,
          category.data,
          monthRange().start,
        );
        return {
          ok: true,
          cartao: cards[0]!.name,
          categoria: category.data,
          gasto,
          somente_leitura: true,
        };
      },
    }),
    projetar_meta: tool({
      description:
        "Projeta em quantos meses uma meta é atingida guardando um valor por mês. Somente leitura.",
      inputSchema: z.object({
        valor_mensal: z.number().positive(),
        meta_id: z.string().optional(),
        termo: z.string().optional(),
      }),
      execute: async (input) => projectGoal(supabase, input),
    }),
    criar_compromisso: tool({
      description:
        "Cadastra um compromisso financeiro. Uma compra parcelada já realizada materializa imediatamente a primeira parcela; recorrências futuras permanecem como compromisso.",
      inputSchema: commitmentInputSchema,
      execute: async (input) =>
        input.tipo === "installment"
          ? createInstallmentPurchase(supabase, user.id, input, {
              operationId: purchaseKey(),
            })
          : createCommitment(supabase, user.id, input),
    }),
    consultar_compromissos: tool({
      description:
        "Somente leitura: lista compromissos financeiros (assinaturas, contas fixas e parcelamentos) com próxima cobrança, gasto fixo mensal, custo anual e o que vence este mês.",
      inputSchema: z.object({
        termo: z.string().optional().describe("Opcional: nome citado, ex: ChatGPT, Netflix"),
      }),
      execute: async (input) => {
        const resumo = await commitmentsSummary(supabase);
        if (!input.termo) return resumo;
        const encontrados = await listCommitments(supabase, { term: input.termo });
        return { ...resumo, encontrados: encontrados.map(serializeCommitment) };
      },
    }),
    editar_compromisso: tool({
      description:
        "Edita um compromisso existente (valor, dia de vencimento, frequência, próxima cobrança) ou cancela/pausa com ativo=false.",
      inputSchema: z.object({ id: z.string(), alteracoes: commitmentPatchSchema }),
      execute: async (input) => updateCommitment(supabase, input.id, input.alteracoes),
    }),
    registrar_pagamento_compromisso: tool({
      description:
        "Registra o pagamento de um compromisso que venceu, criando o lançamento e avançando a próxima cobrança. Nunca duplica o mesmo período.",
      inputSchema: z.object({
        id: z.string().describe("Id do compromisso"),
        data: z.iso.date().describe("Data prevista da ocorrência a pagar"),
        parcela: z.number().int().positive().optional(),
      }),
      execute: async (input) => {
        const rows = await listCommitments(supabase, { onlyActive: false });
        const row = rows.find((r) => r.id === input.id);
        if (!row) return { ok: false, erro: "Compromisso não encontrado" };
        if (
          row.next_charge_at !== input.data ||
          input.data > getLocalDateString() ||
          (row.commitment_type === "installment" && row.installment_current !== input.parcela)
        )
          return {
            ok: false,
            erro: "Confirme o vencimento e a parcela pendente na Agenda.",
          };
        return chargeCommitment(supabase, user.id, row, input.data);
      },
    }),
    criar_meta: tool({
      description: "Cria uma meta financeira de economia.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(120),
        target_amount: z.number().positive(),
      }),
      execute: async (input) => {
        const { error } = await supabase.from("goals").insert({
          user_id: user.id,
          title: input.title,
          target_amount: input.target_amount,
        });
        if (error) return { ok: false, erro: error.message };
        return { ok: true, meta: input };
      },
    }),
    guardar_na_meta: tool({
      description: "Adiciona um valor guardado em uma meta existente, usando o id da meta.",
      inputSchema: z.object({ goal_id: z.string(), amount: z.number().positive() }),
      execute: async (input) => {
        const result = await adjustGoalBalance(
          supabase,
          user.id,
          input.goal_id,
          input.amount,
          operationId + ":goal:" + ++goalIndex,
        );
        if (result.status !== "ok")
          return {
            ok: false,
            erro:
              result.status === "insufficient"
                ? "Saldo insuficiente."
                : "Não foi possível atualizar a meta.",
          };
        return {
          ok: true,
          guardado: result.goal.saved_amount,
          alvo: result.goal.target_amount,
          repetido: result.replayed,
        };
      },
    }),
  };
}
