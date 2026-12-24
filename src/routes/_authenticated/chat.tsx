import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useChat } from "@ai-sdk/react";
import { useNotificationSound } from "@/hooks/use-notification-sound";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputSubmit,
} from "@/components/ai-elements/prompt-input";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { BottomNav } from "@/components/bottom-nav";
import { Button } from "@/components/ui/button";
import { getChatHistory } from "@/lib/finance.functions";
import { getAgenda, type AgendaEvent } from "@/lib/agenda.functions";
import { formatMoney } from "@/lib/format";
import { supabase } from "@/integrations/supabase/client";
import { selectChatContext } from "@/lib/chat-context";
import { queryKeys } from "@/lib/query-keys";
import { useSpeechRecognition } from "@/hooks/use-speech-recognition";
import { Mic, Square } from "lucide-react";
import zenLogo from "@/assets/zen-logo.png";

export const Route = createFileRoute("/_authenticated/chat")({
  head: () => ({
    meta: [
      { title: "Converse com o Zen — BolsoZen" },
      {
        name: "description",
        content: "Registre gastos, receitas e metas conversando naturalmente com o Zen.",
      },
      { property: "og:title", content: "Converse com o Zen — BolsoZen" },
      { property: "og:description", content: "Seu assistente financeiro por conversa." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ChatPage,
});

const SUGGESTIONS = [
  { icon: "🍽️", text: "Gastei R$35 no almoço" },
  { icon: "🚌", text: "Paguei 8 reais de ônibus hoje" },
  { icon: "💰", text: "Recebi meu salário de R$3.200" },
  { icon: "🎯", text: "Quero juntar R$1.000 para viajar" },
  { icon: "📊", text: "Como estão meus gastos este mês?" },
];

function ChatPage() {
  const queryClient = useQueryClient();
  const fetchHistory = useServerFn(getChatHistory);
  const fetchAgenda = useServerFn(getAgenda);
  const { data: history, isLoading } = useQuery({
    queryKey: queryKeys.chatHistory,
    queryFn: () => fetchHistory(),
    staleTime: 0,
    refetchOnMount: "always",
  });
  const { data: agenda } = useQuery({ queryKey: queryKeys.agenda, queryFn: () => fetchAgenda() });

  if (isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center surface-soft">
        <Shimmer>Abrindo sua conversa...</Shimmer>
      </div>
    );
  }

  const lembretes = [...(agenda?.atrasados ?? []), ...(agenda?.hoje ?? [])];

  return (
    <ChatWindow
      key={history?.at(-1)?.id ?? "empty-chat"}
      initialMessages={(history ?? []) as unknown as UIMessage[]}
      reminders={lembretes}
      onRefresh={() => {
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions });
        queryClient.invalidateQueries({ queryKey: queryKeys.goals });
        queryClient.invalidateQueries({ queryKey: queryKeys.agenda });
        queryClient.invalidateQueries({ queryKey: queryKeys.budgets });
        queryClient.invalidateQueries({ queryKey: queryKeys.creditCards });
        queryClient.invalidateQueries({ queryKey: queryKeys.cardInvoice });
      }}
    />
  );
}

function ChatWindow({
  initialMessages,
  reminders,
  onRefresh,
}: {
  initialMessages: UIMessage[];
  reminders: AgendaEvent[];
  onRefresh: () => void;
}) {
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState(false);
  const { notify } = useNotificationSound();
  const [input, setInput] = useState("");
  const [voiceStatus, setVoiceStatus] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { supported, listening, toggle } = useSpeechRecognition({
    onTranscript: (text) => setInput(text),
    onDone: () => setVoiceStatus("Mensagem capturada."),
    onError: (kind) => {
      setVoiceStatus("");
      toast.error(
        kind === "unsupported"
          ? "Seu navegador ainda não suporta comandos por voz."
          : kind === "not-allowed"
            ? "Precisamos da permissão do microfone para ouvir você."
            : "Não consegui ouvir agora. Tente de novo.",
      );
    },
  });

  function toggleVoice() {
    if (!supported) {
      toast.error("Seu navegador ainda não suporta comandos por voz.");
      return;
    }
    setVoiceStatus(listening ? "" : "Ouvindo...");
    toggle();
  }

  useEffect(() => {
    if (!listening && voiceStatus === "Ouvindo...") setVoiceStatus("");
  }, [listening, voiceStatus]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        prepareSendMessagesRequest: ({ messages }) => ({
          body: { messages: selectChatContext(messages) },
        }),
        fetch: async (url, options) => {
          const { data } = await supabase.auth.getSession();
          const headers = new Headers(options?.headers);
          if (data.session) headers.set("Authorization", `Bearer ${data.session.access_token}`);
          return fetch(url, { ...options, headers });
        },
      }),
    [],
  );

  const { messages, sendMessage, status } = useChat({
    id: "zen",
    messages: initialMessages,
    transport,
    onFinish: ({ message, isAbort, isError, isDisconnect }) => {
      const done = message.parts.filter(
        (part) =>
          part.type.startsWith("tool-") &&
          "state" in part &&
          (part as { state?: string }).state === "output-available",
      );
      const editTools = new Set(["tool-editar_transacao", "tool-editar_compromisso"]);
      const saveTools = new Set([
        "tool-registrar_transacao",
        "tool-criar_meta",
        "tool-guardar_na_meta",
        "tool-criar_orcamento",
        "tool-criar_compromisso",
        "tool-registrar_pagamento_compromisso",
      ]);
      const edited = done.some((part) => editTools.has(part.type));
      const saved = done.some((part) => saveTools.has(part.type));
      const transaction = done.some((part) => {
        if (
          ![
            "tool-registrar_transacao",
            "tool-guardar_na_meta",
            "tool-registrar_pagamento_compromisso",
          ].includes(part.type) ||
          !("output" in part)
        )
          return false;
        const output = part.output as {
          ok?: boolean;
          duplicate?: boolean;
          duplicado?: boolean;
          repetido?: boolean;
        } | null;
        return output?.ok === true && !output.duplicate && !output.duplicado && !output.repetido;
      });
      const metadata = message.metadata as { movementConfirmed?: boolean } | undefined;
      if (
        !isAbort &&
        !isError &&
        !isDisconnect &&
        (metadata?.movementConfirmed === true || transaction)
      )
        notify();
      const historyAction = {
        label: "Ver histórico",
        onClick: () => void navigate({ to: "/historico" }),
      };
      if (edited) toast.success("Lançamento atualizado ✓", { action: historyAction });
      else if (saved) toast.success("Registro salvo ✓", { action: historyAction });
      onRefresh();
    },
    onError: () => toast.error("O Zen não conseguiu responder agora. Tente de novo."),
  });

  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches) {
      textareaRef.current?.focus();
    }
  }, [status]);

  const busy = status === "submitted" || status === "streaming";

  function send(text: string) {
    if (!text.trim() || busy) return;
    void sendMessage({ text: text.trim() });
    setInput("");
  }

  return (
    <div className="flex h-dvh w-full max-w-full flex-col overflow-x-clip surface-soft lg:pl-60">
      <header className="border-b border-border bg-card/80 px-5 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-md items-center gap-3 md:max-w-2xl">
          <img src={zenLogo} alt="Zen" width={36} height={36} className="h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold">Zen</h1>
            <p className="truncate text-xs text-muted-foreground">Seu guia financeiro tranquilo</p>
          </div>
        </div>
      </header>

      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden">
        <Conversation className="flex-1">
          <ConversationContent className="mx-auto w-full max-w-md gap-5 px-5 pb-5 md:max-w-2xl md:px-6">
            {!dismissed && reminders.length ? (
              <div className="zen-card animate-fade-in p-4">
                <div className="flex items-center gap-2">
                  <img
                    src={zenLogo}
                    alt=""
                    aria-hidden
                    width={28}
                    height={28}
                    className="h-7 w-7"
                  />
                  <p className="text-sm font-semibold">
                    {reminders.length === 1
                      ? "Tem um compromisso te esperando"
                      : `Você tem ${reminders.length} compromissos pendentes`}
                  </p>
                </div>
                <ul className="mt-3 space-y-2">
                  {reminders.map((event) => (
                    <li key={`${event.id}-${event.date}`} className="text-sm">
                      <p className="text-muted-foreground">
                        {event.installment
                          ? `Hoje vence a parcela ${event.installment.current} de ${event.installment.total ?? "?"} de ${event.description}`
                          : `Hoje vence ${event.description}`}{" "}
                        ({formatMoney(event.amount)}). Posso registrar esse pagamento?
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        className="mt-2"
                        onClick={() => {
                          setDismissed(true);
                          send(`Sim, pode registrar o pagamento de ${event.description}.`);
                        }}
                      >
                        Registrar pagamento
                      </Button>
                    </li>
                  ))}
                </ul>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mt-2"
                  onClick={() => setDismissed(true)}
                >
                  Agora não
                </Button>
              </div>
            ) : null}
            {messages.length === 0 ? (
              <div className="flex animate-fade-in flex-col items-center px-2 py-10 text-center">
                <img src={zenLogo} alt="Zen" width={96} height={96} className="h-24 w-24" />
                <h2 className="mt-4 text-xl font-semibold">Oi! Eu sou o Zen 👋</h2>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  Estou aqui para cuidar dos seus números com você — sem planilhas, sem cobrança.
                  Escreva do seu jeito, eu organizo o resto.
                </p>
                <p className="mt-6 w-full text-left text-xs font-bold uppercase tracking-wide text-muted-foreground">
                  Experimente dizer
                </p>
                <div className="mt-2 w-full space-y-2">
                  {SUGGESTIONS.map((suggestion) => (
                    <Button
                      key={suggestion.text}
                      type="button"
                      variant="outline"
                      onClick={() => send(suggestion.text)}
                      className="zen-card flex h-auto min-h-12 w-full justify-start gap-3 whitespace-normal p-3 text-left text-sm font-medium transition-[transform,box-shadow] hover:shadow-md active:scale-[0.98] motion-reduce:transform-none"
                    >
                      <span aria-hidden className="text-lg">
                        {suggestion.icon}
                      </span>
                      <span className="min-w-0 flex-1">{suggestion.text}</span>
                    </Button>
                  ))}
                </div>
                <p className="mt-6 text-xs text-muted-foreground">
                  Também posso criar metas e te contar como está o seu mês.
                </p>
              </div>
            ) : (
              messages.map((message) => (
                <Message
                  from={message.role}
                  key={message.id}
                  aria-label={message.role === "assistant" ? "Resposta do Zen" : "Sua mensagem"}
                >
                  <MessageContent>
                    {message.parts.map((part, index) =>
                      part.type === "text" ? (
                        <MessageResponse key={index}>{part.text}</MessageResponse>
                      ) : null,
                    )}
                  </MessageContent>
                </Message>
              ))
            )}
            {status === "submitted" ? (
              <div className="px-2 py-3">
                <Shimmer>Zen está pensando...</Shimmer>
              </div>
            ) : null}
          </ConversationContent>
          <ConversationScrollButton aria-label="Ir para a mensagem mais recente" />
        </Conversation>
      </main>

      <div className="border-t border-border bg-card/90 px-4 pt-3 pb-24 backdrop-blur md:px-6 lg:pb-5">
        <PromptInput
          className="mx-auto max-w-md md:max-w-2xl"
          onSubmit={(_message, event) => {
            event.preventDefault();
            send(input);
          }}
        >
          <PromptInputTextarea
            ref={textareaRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            aria-label="Mensagem para o Zen"
            placeholder="Ex: gastei 25 reais no café"
          />
          <PromptInputFooter className="justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Button
                type="button"
                variant={listening ? "default" : "ghost"}
                size="icon"
                onClick={toggleVoice}
                aria-label={listening ? "Parar gravação de voz" : "Falar mensagem"}
                aria-pressed={listening}
                className={`shrink-0 rounded-full transition-transform focus-visible:ring-2 focus-visible:ring-ring active:scale-95 motion-reduce:transform-none ${
                  listening ? "animate-pulse" : ""
                }`}
              >
                {listening ? (
                  <Square className="h-4 w-4" aria-hidden />
                ) : (
                  <Mic className="h-4 w-4" aria-hidden />
                )}
              </Button>
              <span aria-live="polite" className="truncate text-xs text-muted-foreground">
                {voiceStatus}
              </span>
            </div>
            <PromptInputSubmit status={status} disabled={!input.trim() || busy} />
          </PromptInputFooter>
        </PromptInput>
      </div>

      <BottomNav />
    </div>
  );
}
