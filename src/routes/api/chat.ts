import { CONFIRMATION_TTL_MS } from "@/lib/pending-action-safety";
import { settlementMetadata } from "@/lib/financial-settlement-intent.server";
import { readAllById } from "@/lib/read-pages.server";
import { listGoals } from "@/lib/financial-goal-engine.server";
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

import { createAiProvider, isAiDisabled } from "@/lib/ai-provider.server";
import { createAuthedClient, monthRange } from "@/lib/finance.server";
import { listCreditCards } from "@/lib/credit-cards.server";
import { getLocalDateString } from "@/lib/local-date";
import { routeFinancialIntent } from "@/lib/financial-intent-router.server";
import { findPendingCardResolution } from "@/lib/zen-card-clarification";
import { findPendingExpenseClarification } from "@/lib/zen-expense-clarification";
import { findPendingDeleteClarification } from "@/lib/zen-delete-clarification";
import { findPendingRecurringClarification } from "@/lib/zen-recurring-clarification";
import { isFreshExplicitFinancialIntent } from "@/lib/zen-pending-priority";
import { chatRateLimiter, MAX_RAW_BODY_BYTES, validateChatBody } from "@/lib/chat-hardening.server";
import { describeTransaction, listRecentTransactions } from "@/lib/transaction-edit.server";
import {
  installmentAmountFor,
  describeCommitment,
  dueToday,
  syncDueCommitments,
} from "@/lib/commitments.server";

import { createChatTools } from "@/lib/chat-tools.server";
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
  messageMetadata?: object,
  movementConfirmed = false,
): Response {
  const stream = createUIMessageStream({
    originalMessages,
    execute: ({ writer }) => {
      const id = crypto.randomUUID();
      // The cue belongs to this live response only, never to restored history.
      writer.write({
        type: "start",
        messageId: id,
        messageMetadata: movementConfirmed
          ? { ...messageMetadata, movementConfirmed: true }
          : messageMetadata,
      });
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
        if (last?.role !== "user" || !last.id)
          return new Response("Mensagem sem identificador.", { status: 400 });
        const operationId = "chat:" + last.id;
        const turnId = crypto.randomUUID();
        const { error: insertUserError } = await supabase
          .from("chat_messages")
          .insert({ id: turnId, user_id: user.id, role: "user", content: last.parts as never });
        if (insertUserError)
          return new Response("Não consegui salvar sua mensagem. Tente novamente.", {
            status: 503,
          });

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
          const { data: persistedMessages } = await supabase
            .from("chat_messages")
            .select("id,role,content")
            .eq("user_id", user.id)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(50);
          // Confirmation metadata must come from the saved turn, never from client history.
          const messagesForRouting =
            persistedMessages?.[0]?.id === turnId
              ? persistedConversationText(
                  [...persistedMessages].reverse().map((message) => ({
                    role: message.role as "user" | "assistant",
                    content: message.content,
                  })),
                )
              : [];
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
          });
          if (routed.handled) {
            const kind = routed.intent.startsWith("query_") ? "QUERY" : "WRITE";
            console.info(
              "[FIN_ROUTER_" + kind + "] intent=" + routed.intent + " action=" + routed.action,
            );
            const paymentMetadata =
              "idempotencyKey" in routed.data && routed.intent === "settle_card_invoice"
                ? settlementMetadata({ action: routed.action, data: routed.data })
                : undefined;
            const deleteMetadata =
              routed.action === "confirm_required" &&
              "deletePhrase" in routed.data &&
              routed.data.deletePhrase
                ? {
                    deleteTransactionId: routed.data.id,
                    deleteTargetId: routed.data.goalId ?? routed.data.commitmentId,
                    deleteVersion: routed.data.deleteVersion,
                    deletePhrase: routed.data.deletePhrase,
                    deleteDate: routed.data.deleteDate,
                    expiresAt: Date.now() + CONFIRMATION_TTL_MS,
                  }
                : undefined;
            const movementConfirmed =
              (routed.action === "create" &&
                ["create_income", "create_expense", "create_installment"].includes(routed.intent) &&
                "id" in routed.data &&
                !!routed.data.id) ||
              (routed.intent === "settle_card_invoice" && routed.action === "write") ||
              (routed.action === "update" &&
                ["contribute_goal", "withdraw_goal"].includes(routed.intent));
            return deterministicResponse(
              uiMessages,
              routed.response,
              persistAssistantMessage,
              paymentMetadata ?? deleteMetadata,
              movementConfirmed,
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
        const { rows: compromissos } = await syncDueCommitments(supabase, user.id);
        const pendentes = await dueToday(supabase, compromissos);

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
              .lte("occurred_at", getLocalDateString())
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
          tools: createChatTools(supabase, user, activeCards, operationId),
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
