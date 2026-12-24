import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Minus,
  PiggyBank,
  Receipt,
  Sparkles,
  Sun,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { getDashboardAnalyticsData } from "@/lib/dashboard.functions";
import type { DashboardChangeViewModel, DashboardMonthlyViewModel } from "@/lib/dashboard.types";
import { CategoryIcon } from "@/lib/category-icons";
import { formatDate, formatMoney, parseMoneyInput } from "@/lib/format";
import { getLocalDateString } from "@/lib/local-date";
import { queryKeys } from "@/lib/query-keys";
import { greeting } from "@/lib/zen-copy";
import { activateCashBalanceAction } from "@/lib/cash-balance.functions";
import { recordCardInvoicePaymentAction } from "@/lib/card-invoice-payment.functions";
import { validateSpecificPayment } from "@/lib/card-payment-ui";
import { toast } from "sonner";
import { useNotificationSound } from "@/hooks/use-notification-sound";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Seu panorama financeiro — BolsoZen" },
      { name: "description", content: "Resumo mensal, orçamentos e categorias em um só olhar." },
    ],
  }),
  component: Dashboard,
});

function getCurrentYearMonth(): string {
  return getLocalDateString().slice(0, 7);
}

function shiftYearMonth(yearMonth: string, delta: number): string {
  const [yearStr, monthStr] = yearMonth.split("-");
  const shifted = new Date(Date.UTC(Number(yearStr), Number(monthStr) - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

function Dashboard() {
  const [selectedMonth, setSelectedMonth] = useState<string | undefined>(undefined);
  const [hideValues, setHideValues] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem("bolsozen-hide-values") === "true") {
        setHideValues(true);
      }
    } catch {
      // ignore storage access issues
    }
  }, []);

  const togglePrivacy = () => {
    setHideValues((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("bolsozen-hide-values", String(next));
      } catch {
        // ignore storage access issues
      }
      return next;
    });
  };

  const currentMonth = getCurrentYearMonth();
  const activeMonth = selectedMonth ?? currentMonth;
  const fetchDashboard = useServerFn(getDashboardAnalyticsData);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [...queryKeys.dashboardAnalytics, selectedMonth ?? "current"],
    queryFn: () => fetchDashboard(selectedMonth ? { data: { month: selectedMonth } } : undefined),
  });
  const money = (value: number) => (hideValues ? "R$ ••••" : formatMoney(value));
  const privacyAction = (
    <Button
      type="button"
      variant="outline"
      size="icon"
      onClick={togglePrivacy}
      aria-label={hideValues ? "Mostrar valores" : "Ocultar valores"}
      aria-pressed={hideValues}
      className="h-10 w-10 shrink-0 rounded-2xl bg-card/80 shadow-none"
    >
      {hideValues ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
    </Button>
  );

  if (isLoading)
    return (
      <AppShell
        title="Carregando..."
        subtitle="Buscando seu resumo financeiro"
        action={privacyAction}
      >
        <div className="space-y-4" aria-label="Carregando resumo financeiro">
          {[0, 1, 2].map((item) => (
            <div key={item} className="h-28 animate-pulse rounded-3xl bg-muted" />
          ))}
        </div>
      </AppShell>
    );
  if (isError || !data)
    return (
      <AppShell
        title="Não foi possível carregar"
        subtitle="Seu resumo financeiro"
        action={privacyAction}
      >
        <div className="zen-card mt-4 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            Não consegui carregar seu resumo agora. Tente novamente em instantes.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-4 rounded-full"
            onClick={() => refetch()}
          >
            Tentar novamente
          </Button>
        </div>
      </AppShell>
    );
  const hasTransactions =
    data.summary.transactionCount > 0 || Boolean(data.projection?.scheduled.count);
  return (
    <AppShell
      title={greeting(data.displayName)}
      subtitle={data.periodLabel}
      action={privacyAction}
      wide
    >
      <div className="mb-4 flex items-center justify-between gap-2 rounded-2xl border border-border bg-card/80 px-3 py-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Mês anterior"
          onClick={() => setSelectedMonth(shiftYearMonth(activeMonth, -1))}
          className="h-9 w-9 shrink-0 rounded-xl"
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2 text-center">
          <span className="truncate text-sm font-semibold">{data.periodLabel}</span>
          {selectedMonth ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() => setSelectedMonth(undefined)}
              className="h-auto shrink-0 px-1 text-xs font-semibold"
            >
              Mês atual
            </Button>
          ) : null}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Próximo mês"
          disabled={activeMonth >= currentMonth}
          onClick={() => {
            const next = shiftYearMonth(activeMonth, 1);
            setSelectedMonth(next >= currentMonth ? undefined : next);
          }}
          className="h-9 w-9 shrink-0 rounded-xl"
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      <CashAndInvoices data={data} money={money} />
      {!hasTransactions ? (
        <EmptyDashboard data={data} money={money} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(320px,2fr)] lg:items-start lg:gap-6">
          <div className="min-w-0 space-y-4">
            {data.isPartial && <TodaySummary today={data.today} money={money} />}
            <MonthlySummary summary={data.summary} isPartial={data.isPartial} money={money} />
            <ProjectionSummary projection={data.projection} money={money} />
            <MonthlyComparison key={activeMonth} data={data} money={money} />
            <TopCategories categories={data.topCategories} money={money} />
            {data.recurring.count > 0 ? (
              <RecurringSummary recurring={data.recurring} money={money} />
            ) : null}
          </div>
          <aside className="min-w-0 space-y-4">
            <BudgetSummary budgetHealth={data.budgetHealth} />
            <RecentTransactions transactions={data.recentTransactions} money={money} />
            <Goals goals={data.goals} money={money} />
          </aside>
        </div>
      )}
    </AppShell>
  );
}

function CashAndInvoices({
  data,
  money,
}: {
  data: DashboardMonthlyViewModel;
  money: (value: number) => string;
}) {
  const queryClient = useQueryClient();
  const activate = useServerFn(activateCashBalanceAction);
  const recordPayment = useServerFn(recordCardInvoicePaymentAction);
  const { notify } = useNotificationSound();
  const [activationOpen, setActivationOpen] = useState(false);
  const [openingBalance, setOpeningBalance] = useState("");
  const [paymentTarget, setPaymentTarget] = useState<
    DashboardMonthlyViewModel["invoices"][number] | null
  >(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const { user } = Route.useRouteContext();
  const [paymentKey, setPaymentKey] = useState<string | null>(null);
  const paymentStorageKey = (invoice: DashboardMonthlyViewModel["invoices"][number]) =>
    ["bolsozen:pending-invoice", user.id, invoice.cardId, invoice.billingDueDate].join(":");
  function saveAttempt(key: string | null) {
    if (!paymentTarget) return;
    try {
      const storageKey = paymentStorageKey(paymentTarget);
      if (key) sessionStorage.setItem(storageKey, key);
      else sessionStorage.removeItem(storageKey);
    } catch {
      // In storage-restricted browsers the open dialog still retains the key.
    }
  }
  const [paymentError, setPaymentError] = useState("");
  const activation = useMutation({
    mutationFn: () => activate({ data: { openingBalance: parseMoneyInput(openingBalance) } }),
    onSuccess: (result) => {
      setActivationOpen(false);
      setOpeningBalance("");
      toast.success(
        result.status === "ALREADY_ACTIVE"
          ? "O acompanhamento de caixa já está ativo."
          : "Acompanhamento de caixa ativado.",
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
    },
    onError: () => toast.error("Informe um saldo disponível válido."),
  });
  const payment = useMutation({
    mutationFn: (mode: "SPECIFIC_AMOUNT" | "REMAINING") => {
      if (!paymentTarget || !paymentKey) throw new Error("Fatura não selecionada.");
      const validation =
        mode === "SPECIFIC_AMOUNT"
          ? validateSpecificPayment(paymentAmount, paymentTarget.remainingAmount)
          : { valid: true as const, amount: null };
      if (!validation.valid) throw new Error(validation.message);
      saveAttempt(paymentKey);
      return recordPayment({
        data: {
          cardId: paymentTarget.cardId,
          billingDueDate: paymentTarget.billingDueDate,
          mode,
          requestedAmount: validation.amount,
          expectedRemaining: mode === "REMAINING" ? paymentTarget.remainingAmount : null,
          idempotencyKey: paymentKey,
        },
      });
    },
    onSuccess: (result) => {
      saveAttempt(null);
      setPaymentTarget(null);
      setPaymentAmount("");
      setPaymentKey(null);
      setPaymentError("");
      if (!result.idempotentReplay) notify();
      toast.success(
        result.idempotentReplay
          ? "Pagamento já registrado. Nenhuma nova baixa foi feita."
          : "Pagamento da fatura registrado.",
      );
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions });
      queryClient.invalidateQueries({ queryKey: queryKeys.cardInvoice });
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : "";
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
      if (/saldo restante mudou|idempotência|não há saldo/i.test(message)) {
        saveAttempt(null);
        setPaymentTarget(null);
        setPaymentKey(null);
        toast.error("A fatura mudou. Confira os pagamentos e confirme o valor atualizado.");
        return;
      }
      setPaymentError(
        /saldo restante|Informe um valor|valor não pode/i.test(message)
          ? message
          : "Confira o Histórico antes de tentar outro pagamento. Para repetir a tentativa, use o mesmo valor e modalidade.",
      );
      if (message.includes("PARTIAL_SETTLEMENT_SCHEMA_UNAVAILABLE"))
        toast.message("O registro de pagamentos de faturas está desativado.");
      else if (message.includes("saldo restante")) toast.error(message);
      else toast.error("Não consegui registrar o pagamento agora.");
    },
  });
  const openPayment = (invoice: DashboardMonthlyViewModel["invoices"][number]) => {
    setPaymentTarget(invoice);
    setPaymentAmount("");
    let pending: string | null = null;
    try {
      pending = sessionStorage.getItem(paymentStorageKey(invoice));
    } catch {
      /* storage unavailable */
    }
    setPaymentKey(pending ?? globalThis.crypto.randomUUID());
    setPaymentError(
      pending
        ? "Existe uma tentativa sem confirmação. Confira o Histórico ou repita o mesmo pagamento."
        : "",
    );
  };
  const closePayment = () => {
    if (payment.isPending) return;
    setPaymentTarget(null);
    setPaymentAmount("");
    setPaymentKey(null);
    setPaymentError("");
  };
  const dueDateLabel = paymentTarget
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "long" }).format(
        new Date(`${paymentTarget.billingDueDate}T12:00:00`),
      )
    : "";
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-2">
      <section className="zen-card min-w-0 p-5" aria-label="Saldo disponível">
        <div className="flex items-center gap-2">
          <Wallet className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold">Saldo disponível</h2>
        </div>
        {data.cashBalance.status === "NOT_CONFIGURED" ? (
          <>
            <p className="mt-3 text-sm text-muted-foreground">Não configurado</p>
            <Button className="mt-4 rounded-xl" onClick={() => setActivationOpen(true)}>
              Ativar acompanhamento de caixa
            </Button>
          </>
        ) : (
          <>
            <p className="mt-2 text-3xl font-semibold tabular-nums">
              {money(data.cashBalance.balance)}
            </p>
            <p className="mt-2 text-xs text-muted-foreground">
              Receitas menos despesas à vista e pagamentos de fatura. Compras no cartão só entram
              quando pagas.
            </p>
          </>
        )}
      </section>
      <section className="zen-card min-w-0 p-5" aria-label="Faturas a pagar">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-primary" />
            <h2 className="text-base font-semibold">Faturas a pagar</h2>
          </div>
          <span className="text-lg font-semibold tabular-nums">
            {money(data.payableInvoicesTotal)}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Saldo em aberto de todos os vencimentos
        </p>
        {!data.invoicePaymentsEnabled && data.payableInvoicesTotal > 0 && (
          <p className="mt-2 text-sm text-muted-foreground">
            O registro de pagamentos de faturas está desativado nesta instalação.
          </p>
        )}
        {data.invoices.length === 0 ? (
          <div>
            <p className="mt-3 text-sm text-muted-foreground">Nenhuma fatura registrada.</p>
            <Button asChild variant="outline" size="sm" className="mt-3 rounded-xl">
              <Link to="/orcamentos" search={{ tab: "cards" }}>
                Gerenciar cartões
              </Link>
            </Button>
          </div>
        ) : (
          <ul className="mt-3 space-y-2">
            {data.invoices.map((invoice) => (
              <li
                key={`${invoice.cardId}-${invoice.billingDueDate}`}
                className="rounded-2xl bg-muted/50 p-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{invoice.cardName}</p>
                    <p className="text-xs text-muted-foreground">
                      Vencimento {formatDate(invoice.billingDueDate)} · Total{" "}
                      {money(invoice.grossAmount)}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Pago {money(invoice.paidAmount)} · Restante {money(invoice.remainingAmount)}
                    </p>
                  </div>
                  <span className="text-xs font-semibold">
                    {invoice.overdue
                      ? "Vencida"
                      : invoice.status === "UNPAID"
                        ? "A pagar"
                        : invoice.status === "PARTIALLY_PAID"
                          ? "Parcialmente paga"
                          : invoice.status === "PAID"
                            ? "Paga"
                            : invoice.status === "ADJUSTMENT_REQUIRED"
                              ? "Ajuste pendente"
                              : ""}
                  </span>
                </div>
                {data.invoicePaymentsEnabled &&
                invoice.remainingAmount > 0 &&
                invoice.status !== "ADJUSTMENT_REQUIRED" ? (
                  <Button
                    size="sm"
                    className="mt-3 rounded-xl"
                    onClick={() => openPayment(invoice)}
                  >
                    Registrar pagamento
                  </Button>
                ) : null}
                <Button
                  asChild
                  variant="link"
                  size="sm"
                  className="mt-2 h-auto px-0 font-semibold"
                  aria-label={`Ver fatura do ${invoice.cardName} com vencimento em ${formatDate(invoice.billingDueDate)}`}
                >
                  <Link
                    to="/cartoes/$cardId/faturas/$billingDueDate"
                    params={{ cardId: invoice.cardId, billingDueDate: invoice.billingDueDate }}
                  >
                    Ver fatura
                  </Link>
                </Button>
                {invoice.status === "ADJUSTMENT_REQUIRED" ? (
                  <p className="mt-3 text-xs text-amber-700">
                    Há {money(invoice.overpaidAmount)} pagos acima do valor atual projetado.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {data.invoiceAttentionTotal > 0 ? (
          <p className="mt-3 text-xs text-amber-700">
            Há uma fatura cujo valor mudou depois do pagamento.
          </p>
        ) : null}
      </section>
      <Dialog open={activationOpen} onOpenChange={setActivationOpen}>
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Ativar dinheiro disponível</DialogTitle>
            <DialogDescription>
              Informe quanto você tem disponível agora. O histórico anterior não será recalculado.
            </DialogDescription>
          </DialogHeader>
          <label className="text-sm font-semibold" htmlFor="opening-balance">
            Saldo disponível
          </label>
          <Input
            id="opening-balance"
            inputMode="decimal"
            value={openingBalance}
            onChange={(event) => setOpeningBalance(event.target.value)}
            placeholder="0,00"
            aria-describedby="opening-balance-help"
          />
          <p id="opening-balance-help" className="text-xs text-muted-foreground">
            Compras no crédito não reduzem este valor; pagamentos de fatura reduzem.
          </p>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setActivationOpen(false)}>
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={activation.isPending || openingBalance.trim() === ""}
              onClick={() => activation.mutate()}
            >
              Confirmar ativação
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={paymentTarget !== null} onOpenChange={(open) => !open && closePayment()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-3xl">
          <DialogHeader>
            <DialogTitle>Pagamento da fatura</DialogTitle>
            <DialogDescription>
              {paymentTarget
                ? `Fatura ${paymentTarget.cardName}. Vencimento ${dueDateLabel}. O pagamento reduz o dinheiro disponível, sem criar uma nova despesa.${data.cashBalance.status === "NOT_CONFIGURED" ? " O pagamento será registrado, mas o dinheiro disponível ainda não está configurado." : ""}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {paymentTarget ? (
            <div className="grid grid-cols-3 gap-3 rounded-2xl bg-muted/50 p-4 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">Total</p>
                <p className="font-semibold">{formatMoney(paymentTarget.grossAmount)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Já pago</p>
                <p className="font-semibold">{formatMoney(paymentTarget.paidAmount)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Falta pagar</p>
                <p className="font-semibold">{formatMoney(paymentTarget.remainingAmount)}</p>
              </div>
            </div>
          ) : null}
          <label className="text-sm font-semibold" htmlFor="invoice-payment-amount">
            Valor a pagar
          </label>
          <Input
            id="invoice-payment-amount"
            inputMode="decimal"
            value={paymentAmount}
            onChange={(event) => {
              setPaymentAmount(event.target.value);
              setPaymentError("");
            }}
            placeholder="250,00"
            aria-describedby={
              paymentError ? "invoice-payment-help invoice-payment-error" : "invoice-payment-help"
            }
            disabled={payment.isPending}
            autoFocus
          />
          <p id="invoice-payment-help" className="text-xs text-muted-foreground">
            Informe um valor específico ou use o botão para pagar todo o saldo restante.
          </p>
          {paymentError ? (
            <p id="invoice-payment-error" role="alert" className="text-sm text-destructive">
              {paymentError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              onClick={closePayment}
              disabled={payment.isPending}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={payment.isPending || !paymentTarget || paymentTarget.remainingAmount <= 0}
              onClick={() => payment.mutate("REMAINING")}
            >
              Pagar {paymentTarget ? formatMoney(paymentTarget.remainingAmount) : "saldo restante"}{" "}
              restantes
            </Button>
            <Button
              type="button"
              disabled={payment.isPending || !paymentTarget}
              onClick={() => payment.mutate("SPECIFIC_AMOUNT")}
            >
              {payment.isPending ? "Registrando..." : "Pagar valor informado"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
function TodaySummary({
  today,
  money,
}: {
  today: DashboardMonthlyViewModel["today"];
  money: (value: number) => string;
}) {
  return (
    <section className="zen-card animate-fade-in p-5 lg:p-6" aria-label="Resumo do dia">
      <div className="flex items-center gap-2">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-secondary text-primary">
          <Sun className="h-4 w-4" />
        </span>
        <h2 className="text-sm font-bold uppercase tracking-wide text-muted-foreground">
          Resumo do dia
        </h2>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Metric label="Entrou hoje" value={money(today.income)} positive />
        <Metric label="Despesas hoje" value={money(today.expenses)} />
      </div>
    </section>
  );
}
function ProjectionSummary({
  projection,
  money,
}: {
  projection: DashboardMonthlyViewModel["projection"];
  money: (value: number) => string;
}) {
  if (!projection) return null;
  const hasKnown = projection.remainingCurrentMonth.count > 0;
  return (
    <section className="zen-card p-5 lg:p-6" aria-label="Visão à frente">
      <div className="flex items-center gap-2">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-secondary text-primary">
          <CalendarClock className="h-4 w-4" />
        </span>
        <h2 className="text-base font-semibold">Visão à frente</h2>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <p className="text-xs font-semibold text-muted-foreground">Próximos 7 dias</p>
          <p className="mt-1 text-lg font-semibold tabular-nums">
            {money(projection.next7Days.total)}
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold text-muted-foreground">
            Compromissos até o fim do mês
          </p>
          <p className="mt-1 text-lg font-semibold tabular-nums">
            {money(projection.remainingCurrentMonth.total)}
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold text-muted-foreground">Resultado previsto do mês</p>
          <p className="mt-1 text-lg font-semibold tabular-nums">
            {money(projection.resultAfterKnownCommitments)}
          </p>
        </div>
      </div>
      {!hasKnown ? (
        <p className="mt-4 text-sm text-muted-foreground">
          Nenhum compromisso conhecido restante neste mês.
        </p>
      ) : null}
      <p className="mt-4 text-xs text-muted-foreground">
        Lançamentos futuros neste mês · Receitas {money(projection.scheduled.income)} · Despesas{" "}
        {money(projection.scheduled.expenses)}. O resultado previsto inclui esses valores e os
        compromissos pendentes.
      </p>
    </section>
  );
}
function MonthlySummary({
  summary,
  isPartial,
  money,
}: {
  summary: DashboardMonthlyViewModel["summary"];
  isPartial: boolean;
  money: (value: number) => string;
}) {
  const savingsText =
    summary.savingsRate === null
      ? null
      : summary.savingsRate >= 0
        ? `${formatPercent(summary.savingsRate)} da receita preservada`
        : `Despesas superam receitas em ${formatPercent(Math.abs(summary.savingsRate))}`;
  const totalFlow = summary.income + summary.expenses;
  const incomeShare = totalFlow > 0 ? Math.round((summary.income / totalFlow) * 100) : 0;
  return (
    <section
      className="zen-card surface-calm p-6 text-primary-foreground lg:p-7"
      aria-label="Resumo mensal"
    >
      <p className="text-sm font-medium opacity-80">
        Resultado financeiro {isPartial ? "até agora" : "do mês"}
      </p>
      <p className="mt-1 break-words text-3xl font-semibold tabular-nums tracking-tight sm:text-4xl lg:text-5xl">
        {money(summary.balance)}
      </p>
      <div className="mt-5 grid grid-cols-2 gap-3">
        <DarkMetric
          label="Entradas"
          value={money(summary.income)}
          icon={<ArrowUpRight className="h-3.5 w-3.5" />}
        />
        <DarkMetric
          label="Saídas"
          value={money(summary.expenses)}
          icon={<ArrowDownRight className="h-3.5 w-3.5" />}
        />
      </div>
      {totalFlow > 0 ? (
        <div className="mt-4 space-y-1.5">
          <div
            className="h-2 overflow-hidden rounded-full bg-primary-foreground/25"
            role="progressbar"
            aria-label={`Proporção do fluxo: ${incomeShare}% entradas`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={incomeShare}
          >
            <div
              className="h-full rounded-full bg-primary-foreground/90 transition-all duration-500"
              style={{ width: `${incomeShare}%` }}
            />
          </div>
          <div className="flex justify-between text-[11px] font-medium opacity-80">
            <span>Entradas ({incomeShare}%)</span>
            <span>Saídas ({100 - incomeShare}%)</span>
          </div>
        </div>
      ) : null}
      {savingsText ? <p className="mt-4 text-sm font-semibold opacity-90">{savingsText}</p> : null}
    </section>
  );
}
function MonthlyComparison({
  data,
  money,
}: {
  data: DashboardMonthlyViewModel;
  money: (value: number) => string;
}) {
  const [full, setFull] = useState(false);
  const comparison = full ? data.fullComparison : data.comparison;
  return (
    <section className="zen-card p-5" aria-label="Comparação mensal">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">
          Comparado a {data.comparison.previousPeriodLabel}{" "}
          {data.isPartial && !full
            ? "até o dia " + Number(data.previousThrough.slice(-2))
            : "inteiro"}
        </h2>
        {data.isPartial && (
          <Button variant="outline" size="sm" aria-pressed={full} onClick={() => setFull(!full)}>
            {full ? "Mesmo período" : "Mês inteiro"}
          </Button>
        )}
      </div>
      <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <ChangeItem money={money} label="Receitas" change={comparison.income} />
        <ChangeItem money={money} label="Despesas" change={comparison.expenses} />
        <ChangeItem money={money} label="Saldo" change={comparison.balance} />
      </div>
    </section>
  );
}
function ChangeItem({
  label,
  change,
  money,
}: {
  label: string;
  change: DashboardChangeViewModel;
  money: (value: number) => string;
}) {
  const icon =
    change.direction === "increase" ? (
      <ArrowUpRight className="h-4 w-4" />
    ) : change.direction === "decrease" ? (
      <ArrowDownRight className="h-4 w-4" />
    ) : (
      <Minus className="h-4 w-4" />
    );
  const crossing = change.current * change.previous < 0;
  const value = crossing
    ? change.current > 0
      ? "Saiu do déficit"
      : "Entrou em déficit"
    : change.percentageChange === null
      ? change.current === 0
        ? "Sem alteração"
        : "Sem base no mês anterior"
      : change.previous < 0 && change.absoluteChange !== 0
        ? (change.absoluteChange > 0 ? "Déficit caiu " : "Déficit subiu ") +
          formatPercent(Math.abs(change.percentageChange))
        : (change.percentageChange > 0 ? "+" : "") + formatPercent(change.percentageChange);
  return (
    <div className="rounded-2xl bg-muted/60 p-3">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p className="mt-1 flex items-center gap-1 text-sm font-bold tabular-nums">
        {icon}
        {value}
      </p>
      {change.absoluteChange !== 0 && (
        <p className="mt-1 text-sm tabular-nums">
          {change.absoluteChange > 0 ? "+" : "−"}
          {money(Math.abs(change.absoluteChange))}
        </p>
      )}
    </div>
  );
}
function TopCategories({
  categories,
  money,
}: {
  categories: DashboardMonthlyViewModel["topCategories"];
  money: (value: number) => string;
}) {
  const max = categories[0]?.amount ?? 1;
  return (
    <section className="zen-card p-5 lg:p-6" aria-label="Principais categorias de gastos">
      <h2 className="text-base font-semibold">Onde mais gastou</h2>
      {categories.length ? (
        <ul className="mt-4 space-y-3">
          {categories.map((category) => (
            <li key={category.category}>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate font-medium">{category.category}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {money(category.amount)} · {formatPercent(category.percentage)}
                </span>
              </div>
              <div
                className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label={`${category.category}: ${formatPercent(category.percentage)}`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={category.percentage}
              >
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${Math.min(100, Math.max(0, (category.amount / max) * 100))}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">
          Ainda não há categorias de gasto neste mês.
        </p>
      )}
    </section>
  );
}
function BudgetSummary({
  budgetHealth,
}: {
  budgetHealth: DashboardMonthlyViewModel["budgetHealth"];
}) {
  return (
    <section className="zen-card p-5" aria-label="Resumo dos orçamentos">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <PiggyBank className="h-5 w-5 text-primary" />
          <h2 className="text-base font-semibold">Orçamentos</h2>
        </div>
        <Link to="/orcamentos" className="flex items-center gap-1 text-sm font-bold text-primary">
          Ver detalhes <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
      {budgetHealth.total === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">Nenhum orçamento definido neste mês.</p>
      ) : (
        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
          <SummaryCount label="Dentro" value={budgetHealth.normal} />
          <SummaryCount label="Atenção" value={budgetHealth.attention} attention />
          <SummaryCount label="No limite" value={budgetHealth.reached} attention />
          <SummaryCount label="Excedidos" value={budgetHealth.exceeded} exceeded />
        </div>
      )}
      {budgetHealth.projectedOverruns > 0 && (
        <p className="mt-3 text-sm font-semibold text-destructive">
          Orçamentos com excesso previsto ao incluir agendamentos · {budgetHealth.projectedOverruns}
        </p>
      )}
    </section>
  );
}
function RecurringSummary({
  recurring,
  money,
}: {
  recurring: DashboardMonthlyViewModel["recurring"];
  money: (value: number) => string;
}) {
  return (
    <section className="zen-card p-5" aria-label="Resumo de recorrências">
      <p className="text-base font-semibold">Recorrências ativas</p>
      <p className="mt-1 text-sm text-muted-foreground">
        {recurring.count} {recurring.count === 1 ? "recorrência" : "recorrências"} ·{" "}
        {money(recurring.monthlyEquivalent)}/mês em compromissos recorrentes
      </p>
    </section>
  );
}
function RecentTransactions({
  transactions,
  money,
}: {
  transactions: DashboardMonthlyViewModel["recentTransactions"];
  money: (value: number) => string;
}) {
  return (
    <section aria-label="Últimos registros">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-base font-semibold">Últimos registros</h2>
        <Link to="/historico" className="text-sm font-semibold text-primary">
          Ver tudo
        </Link>
      </div>
      <ul className="zen-card mt-3 divide-y divide-border overflow-hidden">
        {transactions.length === 0 ? (
          <li className="p-5 text-center text-sm text-muted-foreground">Nada registrado ainda.</li>
        ) : (
          transactions.map((item) => (
            <li key={item.id} className="flex items-center gap-3 p-4">
              <span
                className={`grid h-10 w-10 shrink-0 place-items-center rounded-2xl ${item.kind === "income" ? "bg-secondary text-primary" : "bg-muted text-foreground"}`}
              >
                {item.kind === "income" ? (
                  <TrendingUp className="h-5 w-5" />
                ) : (
                  <CategoryIcon category={item.category} className="h-5 w-5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{item.description}</p>
                <p className="text-xs text-muted-foreground">
                  {item.category} · {formatDate(item.occurredAt)}
                </p>
              </div>
              <span
                className={`shrink-0 text-sm font-semibold tabular-nums ${item.kind === "income" ? "text-primary" : "text-foreground"}`}
              >
                {item.kind === "income" ? "+" : "-"}
                {money(item.amount)}
              </span>
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
function Goals({
  goals,
  money,
}: {
  goals: DashboardMonthlyViewModel["goals"];
  money: (value: number) => string;
}) {
  if (!goals.length) return null;
  return (
    <section>
      <div className="flex items-center justify-between px-1">
        <h2 className="text-base font-semibold">Suas metas</h2>
        <Link to="/metas" className="text-sm font-semibold text-primary">
          Gerenciar
        </Link>
      </div>
      <ul className="mt-3 space-y-3">
        {goals.map((goal) => {
          const progress =
            goal.targetAmount > 0
              ? Math.min(100, Math.max(0, (goal.savedAmount / goal.targetAmount) * 100))
              : 0;
          return (
            <li key={goal.id} className="zen-card p-4">
              <div className="flex items-center justify-between text-sm font-semibold">
                <span className="truncate">{goal.title}</span>
                <span className="shrink-0 text-primary">{progress.toFixed(0)}%</span>
              </div>
              <div
                className="mt-2 h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label={`${goal.title}: ${progress.toFixed(0)}%`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress)}
              >
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${progress > 0 ? Math.max(progress, 4) : 0}%` }}
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {money(goal.savedAmount)} de {money(goal.targetAmount)}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
function EmptyDashboard({
  data,
  money,
}: {
  data: DashboardMonthlyViewModel;
  money: (value: number) => string;
}) {
  return (
    <div className="space-y-4">
      <section className="zen-card p-6 text-center">
        <Sparkles className="mx-auto h-8 w-8 text-primary" />
        <h2 className="mt-3 text-lg font-semibold">Ainda não há movimentações neste mês.</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Registre um gasto ou uma receita conversando com o Zen.
        </p>
        <Link
          to="/chat"
          className="mt-4 inline-flex items-center gap-1 text-sm font-bold text-primary"
        >
          Conversar com o Zen <ArrowRight className="h-4 w-4" />
        </Link>
      </section>
      <BudgetSummary budgetHealth={data.budgetHealth} />
      <ProjectionSummary projection={data.projection} money={money} />
      {data.recurring.count > 0 ? (
        <RecurringSummary recurring={data.recurring} money={money} />
      ) : null}
    </div>
  );
}
function Metric({
  label,
  value,
  positive = false,
}: {
  label: string;
  value: string;
  positive?: boolean;
}) {
  return (
    <div className="rounded-2xl bg-muted/60 p-3">
      <p className="text-xs font-semibold text-muted-foreground">{label}</p>
      <p
        className={`mt-0.5 text-base font-semibold tabular-nums ${positive ? "text-primary" : ""}`}
      >
        {value}
      </p>
    </div>
  );
}
function DarkMetric({ label, value, icon }: { label: string; value: string; icon: ReactNode }) {
  return (
    <div className="rounded-2xl bg-primary-foreground/15 p-3">
      <span className="flex items-center gap-1 text-xs font-semibold opacity-90">
        {icon}
        {label}
      </span>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}
function SummaryCount({
  label,
  value,
  attention = false,
  exceeded = false,
}: {
  label: string;
  value: number;
  attention?: boolean;
  exceeded?: boolean;
}) {
  return (
    <div className="rounded-2xl bg-muted/60 px-2 py-3">
      <p
        className={`text-xl font-bold ${attention ? "text-amber-700 dark:text-amber-300" : exceeded ? "text-destructive" : "text-primary"}`}
      >
        {value}
      </p>
      <p className="mt-0.5 text-[11px] font-semibold text-muted-foreground">{label}</p>
    </div>
  );
}
function formatPercent(value: number): string {
  return `${value.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
}
