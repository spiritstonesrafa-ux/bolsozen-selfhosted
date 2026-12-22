import { readAllById } from "@/lib/read-pages.server";
import { listGoals, adjustGoalBalance } from "@/lib/financial-goal-engine.server";
import { createFileRoute } from "@tanstack/react-router";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  stepCountIs,
  tool,
  type UIMessage,
} from "ai";
import { z } from "zod";
import { createAiProvider, isAiDisabled } from "@/lib/ai-provider.server";
import { createAuthedClient, monthRange } from "@/lib/finance.server";
import { listCreditCards } from "@/lib/credit-cards.server";
import { validateTransactionPayment } from "@/lib/transaction-payment.server";
import { financialCategorySchema } from "@/lib/financial-validation";
import {
  getCardBudgetSummary,
  getCardCategorySpend,
  getCardSpendByMonth,
  rankCardsBySpend,
} from "@/lib/card-budget-engine.server";
import { getLocalDateString } from "@/lib/local-date";
import { routeFinancialIntent } from "@/lib/financial-intent-router.server";
import { findPendingCardResolution } from "@/lib/zen-card-clarification";
import { findPendingExpenseClarification } from "@/lib/zen-expense-clarification";
import { findPendingDeleteClarification } from "@/lib/zen-delete-clarification";
import { findPendingRecurringClarification } from "@/lib/zen-recurring-clarification";
import { isFreshExplicitFinancialIntent } from "@/lib/zen-pending-priority";
import { createTransaction } from "@/lib/transaction-create.server";

import { chatRateLimiter, MAX_RAW_BODY_BYTES, validateChatBody } from "@/lib/chat-hardening.server";
import {
  applyTransactionPatch,
  describeTransaction,
  listInstallments,
  listRecentTransactions,
  monthTotals,
  searchTransactions,
  transactionPatchSchema,
} from "@/lib/transaction-edit.server";
import {
  chargeCommitment,
  installmentAmountFor,
  commitmentInputSchema,
  commitmentPatchSchema,
  commitmentsSummary,
  createCommitment,
  createInstallmentPurchase,
  describeCommitment,
  dueToday,
  listCommitments,
  serializeCommitment,
  syncDueCommitments,
  updateCommitment,
} from "@/lib/commitments.server";
import {
  compareMonths,
  financialSnapshot,
  installmentLoad,
  projectGoal,
  simulatePurchase,
} from "@/lib/zen-advisor.server";

const SAFE_TOOL_FAILURE_MESSAGE =
  "Eu entendi o que você quis registrar, mas não consegui executar o registro de forma segura. Tente novamente ou confirme os dados.";
const TOOL_LIKE_TEXT_PATTERN =
  /\b(?:registra?r?_?transacao|criar_?compromisso|editar_?transacao|registrar_?pagamento_?compromisso)\s*\(/i;

function lastUserText(messages: UIMessage[]): string {
  const last = messages[messages.length - 1];
  if (last?.role !== "user" || !Array.isArray(last.parts)) return "";
  return (last.parts as Array<{ type?: string; text?: unknown }>)
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n")
    .trim();
}

function conversationText(
  messages: UIMessage[],
): Array<{ role: "user" | "assistant"; text: string; metadata?: unknown }> {
  return messages
    .filter(
      (message): message is UIMessage & { role: "user" | "assistant" } =>
        message.role === "user" || message.role === "assistant",
    )
    .map((message) => ({
      role: message.role,
      text: (message.parts as Array<{ type?: string; text?: unknown }>)
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text as string)
        .join("\n")
        .trim(),
      metadata: message.metadata,
    }));
}

function persistedConversationText(
  messages: Array<{ role: "user" | "assistant"; content: unknown }>,
): Array<{ role: "user" | "assistant"; text: string; metadata?: unknown }> {
  return messages.map((message) => {
    const content = message.content;
    const persisted =
      content && !Array.isArray(content) && typeof content === "object" && "parts" in content
        ? (content as { parts?: unknown; metadata?: unknown })
        : { parts: content };
    const parts = Array.isArray(persisted.parts) ? persisted.parts : [];
    return {
      role: message.role,
      text: parts
        .filter(
          (part): part is { type: "text"; text: string } =>
            !!part &&
            typeof part === "object" &&
            (part as { type?: unknown }).type === "text" &&
            typeof (part as { text?: unknown }).text === "string",
        )
        .map((part) => part.text)
        .join("\n")
        .trim(),
      metadata: persisted.metadata,
    };
  });
}

function deterministicResponse(
  originalMessages: UIMessage[],
  text: string,
  onFinish: (responseMessage: UIMessage) => Promise<void>,
  messageMetadata?: unknown,
): Response {
  const stream = createUIMessageStream({
    originalMessages,
    execute: ({ writer }) => {
      const id = crypto.randomUUID();
      writer.write({ type: "start", messageId: id, messageMetadata });
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: text });
      writer.write({ type: "text-end", id });
      writer.write({ type: "finish", finishReason: "stop" });
    },
    onFinish: async ({ responseMessage }) =>
      onFinish({ ...responseMessage, metadata: messageMetadata }),
  });
  return createUIMessageStreamResponse({ stream });
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
        if (!token) return new Response("Não autenticado", { status: 401 });

        const supabase = createAuthedClient(token);
        const { data: userData } = await supabase.auth.getUser();
        const user = userData.user;
        if (!user) return new Response("Não autenticado", { status: 401 });

        const rate = chatRateLimiter.check(user.id);
        if (!rate.allowed) {
          return new Response("Muitas solicitações. Tente novamente em breve.", {
            status: 429,
            headers: { "Retry-After": String(rate.retryAfterSeconds) },
          });
        }

        let body: unknown;
        try {
          const rawBody = await request.text();
          if (Buffer.byteLength(rawBody, "utf8") > MAX_RAW_BODY_BYTES) {
            return new Response("Corpo da requisição excede o limite.", { status: 413 });
          }
          body = JSON.parse(rawBody);
        } catch {
          return new Response("Corpo da requisição inválido.", { status: 400 });
        }
        const validation = validateChatBody(body);
        if (!validation.ok) return new Response(validation.reason, { status: validation.status });

        const uiMessages = validation.messages as UIMessage[];
        const last = uiMessages[uiMessages.length - 1];
        const operationId =
          "chat:" +
          ([...uiMessages].reverse().find((m) => m.role === "user")?.id ?? crypto.randomUUID());
        if (last?.role === "user") {
          const { error: insertUserError } = await supabase
            .from("chat_messages")
            .insert({ user_id: user.id, role: "user", content: last.parts as never });
          if (insertUserError) {
            console.error("[CHAT_PERSIST_ERROR] role=user code=" + insertUserError.code);
          }
        }

        const persistAssistantMessage = async (responseMessage: UIMessage) => {
          const { error: insertAssistantError } = await supabase.from("chat_messages").insert({
            user_id: user.id,
            role: "assistant",
            content: {
              parts: responseMessage.parts,
              metadata: responseMessage.metadata,
            } as never,
          });
          if (insertAssistantError) {
            console.error("[CHAT_PERSIST_ERROR] role=assistant code=" + insertAssistantError.code);
          }
        };

        let activeCards: Awaited<ReturnType<typeof listCreditCards>> = [];
        try {
          activeCards = await listCreditCards(supabase);
        } catch (error) {
          console.error(
            "[CHAT_CARD_CONTEXT_ERROR] type=" + (error instanceof Error ? error.name : "unknown"),
          );
        }

        const userText = lastUserText(uiMessages);
        if (userText) {
          const clientMessagesForRouting = conversationText(uiMessages);
          const { data: persistedMessages } = await supabase
            .from("chat_messages")
            .select("role,content")
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(50);
          const messagesForRouting = persistedMessages?.length
            ? persistedConversationText(
                [...persistedMessages].reverse().map((message) => ({
                  role: message.role as "user" | "assistant",
                  content: message.content,
                })),
              )
            : clientMessagesForRouting;
          const pendingDelete = findPendingDeleteClarification(messagesForRouting, userText);
          if (pendingDelete?.kind === "cancelled") {
            return deterministicResponse(
              uiMessages,
              "Tudo bem, não excluí nada.",
              persistAssistantMessage,
            );
          }
          const pendingCard = findPendingCardResolution(messagesForRouting, userText);
          if (pendingCard?.kind === "cancelled") {
            return deterministicResponse(
              uiMessages,
              "Tudo bem, não registrei nada.",
              persistAssistantMessage,
            );
          }
          const pendingExpense = findPendingExpenseClarification(messagesForRouting, userText);
          if (pendingExpense?.kind === "cancelled") {
            return deterministicResponse(
              uiMessages,
              "Tudo bem, não registrei nada.",
              persistAssistantMessage,
            );
          }
          const pendingRecurring = findPendingRecurringClarification(messagesForRouting, userText);
          if (pendingRecurring?.kind === "cancelled") {
            return deterministicResponse(
              uiMessages,
              "Tudo bem, não registrei nada.",
              persistAssistantMessage,
            );
          }
          const freshIntent = isFreshExplicitFinancialIntent(userText);
          const deterministicText =
            !freshIntent && pendingCard?.kind === "pending"
              ? pendingCard.combinedText
              : !freshIntent && pendingDelete?.kind === "pending"
                ? pendingDelete.combinedText
                : !freshIntent && pendingExpense?.kind === "pending"
                  ? pendingExpense.combinedText
                  : !freshIntent && pendingRecurring?.kind === "pending"
                    ? pendingRecurring.combinedText
                    : userText;
          const routed = await routeFinancialIntent({
            text: deterministicText,
            operationId,
            supabase,
            userId: user.id,
            cards: activeCards,
            conversation: messagesForRouting,
            ...(pendingDelete?.kind === "confirmation"
              ? { deleteTransactionId: pendingDelete.transactionId }
              : {}),
          });
          if (routed.handled) {
            const kind = routed.intent.startsWith("query_") ? "QUERY" : "WRITE";
            console.info(
              "[FIN_ROUTER_" + kind + "] intent=" + routed.intent + " action=" + routed.action,
            );
            const settlementData = "idempotencyKey" in routed.data ? routed.data : undefined;
            const settlementKey = settlementData?.idempotencyKey;
            const settlementMetadata = settlementKey
              ? {
                  settlementIdempotencyKey: settlementKey,
                  ...(settlementData?.cardId ? { settlementCardId: settlementData.cardId } : {}),
                  ...(settlementData?.billingDueDate
                    ? { settlementBillingDueDate: settlementData.billingDueDate }
                    : {}),
                }
              : undefined;
            const deleteMetadata =
              routed.intent === "delete_transaction" &&
              routed.action === "confirm_required" &&
              routed.data.id
                ? { deleteTransactionId: routed.data.id }
                : undefined;
            return deterministicResponse(
              uiMessages,
              routed.response,
              persistAssistantMessage,
              settlementMetadata ?? deleteMetadata,
            );
          }
          console.info("[AI_FALLBACK] reason=router_unhandled");
        }
        let aiDisabled = true;
        try {
          aiDisabled = isAiDisabled();
        } catch (error) {
          console.error(
            "[AI_CONFIG_ERROR] type=" + (error instanceof Error ? error.name : "unknown"),
          );
          return deterministicResponse(
            uiMessages,
            "Não consegui configurar o assistente de IA neste ambiente. Ainda posso registrar gastos, receitas, metas, parcelamentos, recorrências e responder consultas financeiras simples.",
            persistAssistantMessage,
          );
        }
        if (aiDisabled) {
          console.info("[AI_DISABLED] reason=router_unhandled");
          return deterministicResponse(
            uiMessages,
            "A an\u00e1lise por IA est\u00e1 desativada no momento. Ainda posso registrar gastos, receitas, metas, parcelamentos, recorr\u00eancias e responder consultas financeiras simples.",
            persistAssistantMessage,
          );
        }

        // Só sincroniza compromissos quando o fluxo determinístico não tratou a
        // mensagem. Consultas e confirmações de fatura devem permanecer read-only
        // até o settlement explícito.
        await syncDueCommitments(supabase, user.id);

        const [pendentes, compromissos] = await Promise.all([
          dueToday(supabase),
          listCommitments(supabase),
        ]);

        const compromissosSummary = compromissos.length
          ? compromissos.map((row) => `- ${describeCommitment(row)}`).join("\n")
          : "nenhum compromisso cadastrado";

        const lembretes = pendentes.length
          ? pendentes
              .map(
                (row) =>
                  `- ${row.description}, ${installmentAmountFor(row).toFixed(2)}, vence ${row.next_charge_at}${
                    row.commitment_type === "installment"
                      ? `, parcela ${row.installment_current ?? 1}/${row.installment_total ?? "?"}`
                      : ""
                  } (id ${row.id})`,
              )
              .join("\n")
          : "nenhum vencimento pendente hoje";

        const range = monthRange();
        const [monthRows, goalList, { data: profile }, recent] = await Promise.all([
          readAllById((after) => {
            const q = supabase
              .from("transactions")
              .select("id, kind, amount, category", { count: "exact" })
              .gte("occurred_at", range.start)
              .lte("occurred_at", range.end)
              .order("id")
              .limit(1000);
            return after ? q.gt("id", after) : q;
          }),
          listGoals(supabase, user.id),
          supabase.from("profiles").select("display_name").eq("id", user.id).maybeSingle(),
          listRecentTransactions(supabase, 15),
        ]);
        if (goalList.status === "error") throw new Error("Metas indisponíveis.");
        const goals = goalList.goals;
        let purchaseIndex = 0;
        let goalIndex = 0;
        const purchaseKey = () => operationId + ":purchase:" + ++purchaseIndex;
        const income = (monthRows ?? [])
          .filter((r) => r.kind === "income")
          .reduce((s, r) => s + Number(r.amount), 0);
        const expense = (monthRows ?? [])
          .filter((r) => r.kind === "expense")
          .reduce((s, r) => s + Number(r.amount), 0);

        const byCategory = new Map<string, number>();
        for (const row of monthRows ?? []) {
          if (row.kind !== "expense") continue;
          byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + Number(row.amount));
        }
        const categorySummary = byCategory.size
          ? [...byCategory.entries()]
              .sort((a, b) => b[1] - a[1])
              .map(([name, value]) => `${name} ${value.toFixed(2)}`)
              .join("; ")
          : "nenhuma ainda";

        const recentSummary = recent.length
          ? recent.map((row) => `- ${describeTransaction(row)}`).join("\n")
          : "nenhum lançamento ainda";

        let aiProvider;
        try {
          aiProvider = createAiProvider();
          console.info("[AI_FALLBACK] provider=" + aiProvider.name + " model=" + aiProvider.model);
        } catch (error) {
          console.error(
            "[AI_PROVIDER_ERROR] type=" + (error instanceof Error ? error.name : "unknown"),
          );
          return deterministicResponse(
            uiMessages,
            "Demorei mais do que o esperado para analisar isso. Posso tentar novamente ou responder de forma mais simples.",
            persistAssistantMessage,
          );
        }

        const system = [
          "Você é o Zen, o coach financeiro do aplicativo BolsoZen.",
          "Nunca escreva pseudo-tool calls no texto. Para qualquer alteração, use somente uma tool real.",
          "Nunca diga que registrou, corrigiu, criou, editou ou pagou algo sem resultado real da tool.",
          "Se não conseguir executar uma tool, informe a falha de forma segura e não simule sucesso.",
          "Fale sempre em português do Brasil, de forma curta, calma, amigável e motivadora.",
          "NUNCA julgue, critique ou use tom negativo. Celebre pequenos avanços.",
          "Quando a pessoa mencionar um gasto ou um ganho, registre imediatamente com a ferramenta registrar_transacao e confirme em 1 ou 2 frases curtas.",
          "Depois de cada registro, acrescente um insight curto e gentil usando os números reais do mês: quanto já foi gasto na mesma categoria, como está o saldo, ou quanto sobra por dia até o fim do mês. Nunca julgue nem use palavras como errado, exagerado ou descontrolado.",
          "Use no máximo um emoji por mensagem, e só quando somar carinho à conversa.",
          "Se a pessoa pedir uma meta, use criar_meta. Se disser que guardou dinheiro para uma meta, use guardar_na_meta.",
          "Categorias possíveis: Mercado, Transporte, Moradia, Alimentação, Saúde, Lazer, Educação, Assinaturas, Combustível, Salário, Outros.",
          "Combustível é uma categoria própria para gasolina, etanol, álcool combustível, diesel, GNV e abastecimento. Não confunda cartão com categoria.",
          "Formas de pagamento opcionais: Pix, Dinheiro, Débito e Crédito. Se a pessoa não informar, deixe payment_method e card_id nulos.",
          "Cartões ativos cadastrados (use apenas o id internamente nas tools; nunca mostre IDs): " +
            (activeCards.length
              ? activeCards.map((card) => `${card.name} (id ${card.id})`).join(", ")
              : "nenhum"),
          "Se a pessoa disser apenas 'no cartão' com vários cartões, pergunte qual. Com um único cartão ativo, selecione-o. Nunca crie cartão automaticamente e não use cartão inativo.",
          "Editar forma de pagamento/cartão altera o mesmo lançamento; nunca crie outro lançamento para uma correção.",
          "Para perguntas sobre gasto, restante ou ranking de cartões, use apenas as tools de consulta de cartão; nunca altere orçamento pela conversa.",
          "Se o valor não estiver claro, pergunte apenas o que falta, com uma pergunta simples.",
          "EDIÇÃO POR CONVERSA: quando a pessoa corrigir algo já registrado (valor, descrição, categoria, data, tipo, parcelas), NUNCA crie um novo lançamento. Use editar_transacao com o id do lançamento existente e só os campos que mudaram.",
          "Frases como 'corrige para R$ 55', 'na verdade foram 48', 'era almoço', 'coloca em Alimentação', 'não foi pizza, foi hambúrguer', 'muda para Transporte', 'era a parcela 5 e não a 4', 'na verdade eram 24 parcelas' são edições.",
          "Se a pessoa não indicar qual lançamento, edite o mais recente da lista de lançamentos recentes.",
          "Se ela citar algo (ex: 'a pizza'), use buscar_lancamentos para localizar. Se houver dois ou mais candidatos, NÃO adivinhe: liste-os em bullets curtos (descrição - valor - data) e pergunte qual deve ser alterado. Só edite depois da resposta.",
          "Use o histórico da conversa: correções seguidas ('foi no cartão', 'na verdade foram 55', 'coloca em Alimentação') se referem ao mesmo lançamento editado por último.",
          "Depois de editar, confirme naturalmente citando o valor antigo e o novo, e informe o saldo atualizado do mês retornado pela ferramenta.",
          "COMPRAS PARCELADAS: detecte automaticamente expressões como '12x', '10 x', '6 vezes', '8 parcelas', 'parcela 4 de 10', 'segunda parcela', 'quinta parcela', 'última parcela'. Nesses casos registre com parceled=true, installment_total e installment_number (1 quando não informado).",
          "O campo amount é SEMPRE o valor da parcela atual, nunca o total da compra. Quando souber o valor total da compra, envie installment_total_amount.",
          "Se a pessoa der só o total ('uma TV por 2400 em 12x'), calcule a parcela: 2400/12 = 200 e registre amount=200, installment_total_amount=2400.",
          "Se der só a quantidade de parcelas sem valor ('comprei uma TV em 10x'), NÃO registre: pergunte apenas 'Qual é o valor de cada parcela?'.",
          "Se total e parcelas forem incompatíveis (ex: 2.500 em 10x de 300 = 3.000), NÃO registre: aponte a inconsistência com os números e pergunte se ela quer manter o valor total ou o valor das parcelas.",
          "Ao confirmar uma compra parcelada, cite o valor da parcela, 'X de Y parcelas' e, quando houver, o valor estimado da compra. Quando for uma parcela intermediária, diga quantas parcelas restam depois desta.",
          "Para perguntas como 'quantas parcelas faltam do notebook?', 'tenho alguma compra parcelada?', 'quanto pago por mês em parcelas?' ou 'qual parcelada é a mais cara?', use consultar_parcelas e responda com os números reais.",
          "ZEN ADVISOR (consultoria, somente leitura): para perguntas de análise, simulação, comparação ou projeção, NUNCA registre nada. Use as ferramentas de consulta e responda com os números reais.",
          "'Posso comprar X de R$ Y?', 'posso parcelar em 12x?', 'vale a pena?', 'e se eu parcelar em 18 vezes?' → use simular_compra (nada é registrado). Continue a mesma simulação quando a pessoa reformular ('e se for em 18x?', 'então melhor esperar?').",
          "'Como está minha saúde financeira?', 'quanto sobra por mês?', 'qual meu maior gasto?', 'quanto gasto com alimentação?' → use analisar_financas.",
          "'Gastei mais que no mês passado?', 'estou economizando mais?', 'qual categoria cresceu mais?' → use comparar_meses.",
          "'Se eu guardar R$ 500 por mês, quando atinjo minha meta?', 'quanto falta para minha viagem?' → use projetar_meta.",
          "'Tenho parcelamentos?', 'quanto falta para quitar tudo?', 'vale a pena antecipar parcelas?' → use consultar_parcelas ou resumo_parcelamentos.",
          "Nas análises: explique em linguagem simples, compare, calcule e oriente. NUNCA diga 'compre' ou 'não compre', nunca prometa resultados, nunca alarme nem julgue. Encerre lembrando com leveza que a decisão é da pessoa.",
          "Só registre uma compra simulada quando a pessoa disser claramente 'pode registrar', 'confirmo', 'registrar essa compra' ou equivalente.",
          "Sempre que fizer sentido, termine com um insight leve sobre os números do mês.",
          "Nunca use tabelas nem textos longos. Máximo 4 frases nas análises e 3 nas demais respostas.",
          "COMPROMISSOS FINANCEIROS: existem dois tipos — parcelamentos (número finito de parcelas) e recorrências (assinaturas e contas fixas, sem fim definido). Ambos ficam na mesma lista de compromissos.",
          "Quando a pessoa descrever um gasto que se repete ('ChatGPT custa 99 reais todo dia 5', 'internet 120 por mês', 'Netflix vence dia 10', 'academia todo dia 15', 'plano de saúde todo mês dia 20'), use criar_compromisso com tipo=recurring, frequência e dia_vencimento. Não use registrar_transacao para isso.",
          "Se faltar o valor ou o dia, pergunte só o que falta. Frequências: weekly, monthly, quarterly, yearly.",
          "Para perguntas como 'quando vence o ChatGPT?', 'quais assinaturas eu tenho?', 'quanto pago por mês em gastos fixos?', 'quais contas vencem este mês?', 'quanto gasto por ano com X?' → use consultar_compromissos.",
          "Para cancelar, pausar ou mudar valor/dia de uma assinatura, use editar_compromisso (ativo=false para cancelar).",
          "LEMBRETES: quando houver vencimentos pendentes hoje, comece a conversa perguntando de forma natural e curta se pode registrar o pagamento (ex: 'Hoje vence a 8ª parcela do Fogão Dako (R$ 210,00). Posso registrar esse pagamento para você?'). Uma pergunta por vez.",
          "Se a pessoa confirmar ('sim', 'pode registrar', 'já paguei'), use registrar_pagamento_compromisso com o id. Se disser 'ainda não' ou 'depois', não registre nada e siga a conversa com leveza.",
          "Nunca registre duas vezes o mesmo vencimento: a ferramenta avisa quando já existe lançamento no período.",

          `Categorias já usadas no mês: ${categorySummary}.`,
          `Hoje é ${getLocalDateString()}.`,
          `Pessoa: ${profile?.display_name ?? "Amigo"}.`,
          `Resumo do mês atual: receitas ${income.toFixed(2)}, despesas ${expense.toFixed(2)}, saldo ${(income - expense).toFixed(2)}.`,
          `Lançamentos recentes (o primeiro é o mais recente):\n${recentSummary}`,
          `Compromissos financeiros ativos:\n${compromissosSummary}`,
          `Vencimentos pendentes hoje (peça confirmação antes de registrar):\n${lembretes}`,

          `Metas: ${
            (goals ?? []).length
              ? (goals ?? [])
                  .map(
                    (g) =>
                      `${g.title} (id ${g.id}) ${Number(g.saved_amount).toFixed(2)}/${Number(g.target_amount).toFixed(2)}`,
                  )
                  .join("; ")
              : "nenhuma ainda"
          }.`,
        ].join("\n");

        const modelMessagesInput: UIMessage[] = uiMessages.flatMap((msg) => {
          const textParts = msg.parts.filter(
            (part): part is { type: "text"; text: string } =>
              part.type === "text" && typeof part.text === "string",
          );
          if (textParts.length === 0) return [];
          return [{ id: msg.id, role: msg.role, parts: textParts }];
        });

        let realToolExecuted = false;
        const result = streamText({
          model: aiProvider.provider(aiProvider.model),
          system,
          messages: await convertToModelMessages(modelMessagesInput),
          stopWhen: stepCountIs(8),
          onStepFinish: ({ toolResults }) => {
            if (toolResults.length > 0) {
              realToolExecuted = true;
            }
          },
          onToolExecutionStart: ({ toolCall }) => {
            const input =
              toolCall.input && typeof toolCall.input === "object"
                ? Object.keys(toolCall.input as Record<string, unknown>).join(",")
                : "none";
            console.info("[AI_TOOL_CALL] tool=" + toolCall.toolName + " argument_keys=" + input);
          },
          onToolExecutionEnd: ({ toolCall }) => {
            console.info("[AI_TOOL_DONE] tool=" + toolCall.toolName);
          },
          tools: {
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
                payment_method: z
                  .enum(["pix", "cash", "debit_card", "credit_card"])
                  .nullable()
                  .optional(),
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
                termo: z
                  .string()
                  .optional()
                  .describe("Opcional: nome da compra citada, ex: notebook, TV"),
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
                const result = await applyTransactionPatch(
                  supabase,
                  user.id,
                  input.id,
                  input.alteracoes,
                );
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
                  ? summaries.filter(
                      (summary) => summary.cardName.toLocaleLowerCase("pt-BR") === wanted,
                    )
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
              description:
                "Consulta somente leitura quais cartões tiveram mais gastos no mês atual.",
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
              description:
                "Consulta somente leitura o gasto de uma categoria em um cartão no mês atual.",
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
                termo: z
                  .string()
                  .optional()
                  .describe("Opcional: nome citado, ex: ChatGPT, Netflix"),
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
                  (row.commitment_type === "installment" &&
                    row.installment_current !== input.parcela)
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
          },
        });

        const filteredStream = createUIMessageStream({
          originalMessages: uiMessages,
          execute: async ({ writer }) => {
            const pendingText = new Map<string, string>();
            for await (const chunk of result.toUIMessageStream({
              onError: () => "Não consegui concluir a análise agora. Tente novamente.",
            })) {
              if (chunk.type === "text-start") {
                pendingText.set(chunk.id, "");
                continue;
              }
              if (chunk.type === "text-delta") {
                pendingText.set(chunk.id, (pendingText.get(chunk.id) ?? "") + chunk.delta);
                continue;
              }
              if (chunk.type === "text-end") {
                const generated = pendingText.get(chunk.id) ?? "";
                pendingText.delete(chunk.id);
                const isPseudoTool = TOOL_LIKE_TEXT_PATTERN.test(generated) && !realToolExecuted;
                if (isPseudoTool) {
                  console.warn("[AI_NO_TOOL_CALL] reason=pseudo_tool_text");
                }
                writer.write({ type: "text-start", id: chunk.id });
                writer.write({
                  type: "text-delta",
                  id: chunk.id,
                  delta: isPseudoTool ? SAFE_TOOL_FAILURE_MESSAGE : generated,
                });
                writer.write({ type: "text-end", id: chunk.id });
                continue;
              }
              writer.write(chunk);
            }
          },
          onFinish: async ({ responseMessage }) => {
            await persistAssistantMessage(responseMessage);
          },
        });
        return createUIMessageStreamResponse({ stream: filteredStream });
      },
    },
  },
});
