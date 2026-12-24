import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, Bell, CalendarDays, CreditCard, Repeat, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useNotificationSound } from "@/hooks/use-notification-sound";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CategoryIcon } from "@/lib/category-icons";
import { formatDate, formatMoney } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import {
  deactivateRecurringCommitment,
  getAgenda,
  payCommitment,
  type AgendaEvent,
} from "@/lib/agenda.functions";

export const Route = createFileRoute("/_authenticated/agenda")({
  head: () => ({
    meta: [
      { title: "Agenda Financeira — BolsoZen" },
      {
        name: "description",
        content:
          "Veja o que vence hoje, nos próximos dias, suas parcelas ativas e assinaturas recorrentes.",
      },
      { property: "og:title", content: "Agenda Financeira — BolsoZen" },
      {
        property: "og:description",
        content: "Seus compromissos financeiros organizados por data.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AgendaPage,
});

function Section({
  icon: Icon,
  title,
  hint,
  children,
}: {
  icon: typeof Bell;
  title: string;
  hint?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-5">
      <div className="mb-2 flex items-center gap-2">
        <Icon className="h-4 w-4 text-primary" aria-hidden />
        <h2 className="text-sm font-bold uppercase tracking-wide text-muted-foreground">{title}</h2>
      </div>
      {hint ? <p className="mb-2 text-sm text-muted-foreground">{hint}</p> : null}
      {children}
    </section>
  );
}

function EventRow({
  event,
  onPay,
  paying,
  overdue,
}: {
  event: AgendaEvent;
  onPay?: () => void;
  paying?: boolean;
  overdue?: boolean;
}) {
  return (
    <li className="zen-card flex items-center gap-3 p-3">
      <CategoryIcon category={event.category} className="h-5 w-5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{event.description}</p>
        <p className="truncate text-xs text-muted-foreground">
          {event.installment
            ? `💳 ${event.installment.current}/${event.installment.total ?? "?"}`
            : `🔁 ${event.label}`}
          {" · "}
          {overdue ? `Venceu em ${formatDate(event.date)}` : formatDate(event.date)}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-sm font-bold tabular-nums">{formatMoney(event.amount)}</span>
        {onPay ? (
          <Button size="sm" onClick={onPay} disabled={paying}>
            Registrar
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function AgendaPage() {
  const { notify } = useNotificationSound();
  const queryClient = useQueryClient();
  const fetchAgenda = useServerFn(getAgenda);
  const pay = useServerFn(payCommitment);
  const deactivateRecurring = useServerFn(deactivateRecurringCommitment);
  const [recurringToDelete, setRecurringToDelete] = useState<{
    id: string;
    descricao: string;
    valor: number;
    dia: number | null;
  } | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: queryKeys.agenda,
    queryFn: () => fetchAgenda(),
  });

  const payMutation = useMutation({
    mutationFn: ({ id, date, period }: AgendaEvent) => pay({ data: { id, date, period } }),
    onSuccess: (result) => {
      if (result.concluido) toast.success("Parcelamento quitado! 🎉");
      else toast.success("Pagamento registrado ✓");
      if (!result.duplicado) notify();
      for (const key of [
        queryKeys.agenda,
        queryKeys.dashboardAnalytics,
        queryKeys.transactions,
        queryKeys.budgetsCurrent,
        queryKeys.cardBudgetsCurrentMonth,
        queryKeys.creditCards,
        queryKeys.cardInvoice,
      ]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
    onError: () => {
      void refetch();
      toast.error("Não consegui confirmar o pagamento. Confira a Agenda atualizada.");
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => deactivateRecurring({ data: { id } }),
    onSuccess: () => {
      toast.success("Recorr\u00eancia removida.");
      setRecurringToDelete(null);
      for (const key of [queryKeys.agenda, queryKeys.dashboardAnalytics]) {
        queryClient.invalidateQueries({ queryKey: key });
      }
    },
    onError: () => toast.error("Não consegui remover essa recorrência agora."),
  });

  const empty =
    data &&
    !data.hoje.length &&
    !data.atrasados.length &&
    !data.proximos30.length &&
    !data.parcelamentos.length &&
    !data.recorrencias.length;

  return (
    <AppShell title="Agenda Financeira" subtitle="Seus compromissos, por data" wide>
      {isError ? (
        <div className="zen-card mt-4 p-5" role="alert">
          Não foi possível carregar seus compromissos.{" "}
          <Button onClick={() => void refetch()}>Tentar novamente</Button>
        </div>
      ) : isLoading ? (
        <div className="mt-4 space-y-3" aria-label="Carregando sua agenda">
          {[0, 1, 2].map((item) => (
            <div key={item} className="h-20 animate-pulse rounded-3xl bg-muted" />
          ))}
        </div>
      ) : empty ? (
        <div className="zen-card mt-4 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            Você ainda não tem compromissos cadastrados. Diga ao Zen algo como “Netflix R$ 39 todo
            dia 10” e eu cuido do resto.
          </p>
          <Button asChild className="mt-4">
            <Link to="/chat">Conversar com o Zen</Link>
          </Button>
        </div>
      ) : (
        <div className="pb-6">
          {data!.atrasados.length ? (
            <Section icon={AlertTriangle} title="Pagamentos pendentes">
              <ul className="space-y-2">
                {data!.atrasados.map((event) => (
                  <EventRow
                    key={`${event.id}-${event.date}`}
                    event={event}
                    overdue
                    paying={payMutation.isPending}
                    onPay={() => payMutation.mutate(event)}
                  />
                ))}
              </ul>
            </Section>
          ) : null}

          <Section
            icon={Bell}
            title="Hoje"
            hint={data!.hoje.length ? undefined : "Hoje é um dia tranquilo. Nada vence."}
          >
            {data!.hoje.length ? (
              <ul className="space-y-2">
                {data!.hoje.map((event) => (
                  <EventRow
                    key={`${event.id}-${event.date}`}
                    event={event}
                    paying={payMutation.isPending}
                    onPay={() => payMutation.mutate(event)}
                  />
                ))}
              </ul>
            ) : null}
          </Section>

          <Section
            icon={CalendarDays}
            title="Próximos 7 dias"
            hint={data!.proximos7.length ? undefined : "Nenhum compromisso nesta semana."}
          >
            <ul className="space-y-2">
              {data!.proximos7.map((event) => (
                <EventRow key={`7-${event.id}-${event.date}`} event={event} />
              ))}
            </ul>
          </Section>

          <Section
            icon={CalendarDays}
            title="Próximos 30 dias"
            hint={
              data!.proximos30.length
                ? `Total previsto: ${formatMoney(data!.totais.proximos30)}`
                : "Nada previsto para os próximos 30 dias."
            }
          >
            <ul className="space-y-2">
              {data!.proximos30.map((event) => (
                <EventRow key={`30-${event.id}-${event.date}`} event={event} />
              ))}
            </ul>
          </Section>

          {data!.parcelamentos.length ? (
            <Section icon={CreditCard} title="Parcelamentos ativos">
              <ul className="space-y-2">
                {data!.parcelamentos.map((item) => (
                  <li key={item.id} className="zen-card p-3">
                    <div className="flex items-center justify-between gap-3">
                      <p className="truncate text-sm font-semibold">{item.descricao}</p>
                      <span className="text-sm font-bold tabular-nums">
                        {formatMoney(item.valor)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      💳 {item.parcela_atual}/{item.total_parcelas}
                      {item.parcelas_restantes
                        ? ` · Faltam ${item.parcelas_restantes} parcelas (${formatMoney(item.valor_restante ?? 0)})`
                        : ""}
                      {item.proxima_cobranca
                        ? ` · Próxima ${formatDate(item.proxima_cobranca)}`
                        : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}

          {data!.recorrencias.length ? (
            <Section
              icon={Repeat}
              title="Gastos recorrentes"
              hint={`Comprometimento mensal: ${formatMoney(data!.totais.comprometimento_mensal)}`}
            >
              <ul className="space-y-2">
                {data!.recorrencias.map((item) => (
                  <li key={item.id} className="zen-card p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <p className="truncate text-sm font-semibold">{item.descricao}</p>
                        {!item.gerar_automaticamente ? (
                          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            Pausada
                          </span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span className="text-sm font-bold tabular-nums">
                          {formatMoney(item.valor)}
                        </span>
                        <Button
                          type="button"
                          aria-label={`Excluir recorr\u00eancia ${item.descricao} de ${formatMoney(item.valor)}`}
                          title={"Excluir recorr\u00eancia"}
                          onClick={() =>
                            setRecurringToDelete({
                              id: item.id,
                              descricao: item.descricao,
                              valor: item.valor,
                              dia: item.dia_vencimento,
                            })
                          }
                          disabled={deactivateMutation.isPending}
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 rounded-xl text-muted-foreground hover:text-destructive"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      🔁 {item.rotulo}
                      {item.proxima_cobranca
                        ? ` · Próxima cobrança ${formatDate(item.proxima_cobranca)}`
                        : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
      )}
      <AlertDialog
        open={recurringToDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deactivateMutation.isPending) setRecurringToDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{"Excluir recorr\u00eancia?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {recurringToDelete
                ? `Excluir a recorr\u00eancia ${recurringToDelete.descricao} de ${formatMoney(recurringToDelete.valor)}${recurringToDelete.dia ? `, vencimento dia ${recurringToDelete.dia}` : ""}?`
                : ""}
              {
                " As transa\u00e7\u00f5es j\u00e1 registradas no hist\u00f3rico ser\u00e3o mantidas."
              }
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deactivateMutation.isPending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={!recurringToDelete || deactivateMutation.isPending}
              onClick={() => {
                if (recurringToDelete) deactivateMutation.mutate(recurringToDelete.id);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deactivateMutation.isPending ? "Excluindo..." : "Excluir recorr\u00eancia"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>{" "}
    </AppShell>
  );
}
