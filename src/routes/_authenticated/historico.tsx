import { getLocalDateString } from "@/lib/local-date";
import { useNotificationSound } from "@/hooks/use-notification-sound";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { manualTransactionSchema, type ManualTransaction } from "@/lib/manual-transaction";
import { useEffect, useState, useRef } from "react";
import { Pencil, Plus, Search, Trash2, TrendingUp, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  createManualTransaction,
  deleteTransaction,
  listFinancialHistory,
  updateManualTransaction,
} from "@/lib/finance.functions";
import { CATEGORIES, formatDate, formatMoney, parseMoneyInput } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { CategoryIcon } from "@/lib/category-icons";

export const Route = createFileRoute("/_authenticated/historico")({
  head: () => ({
    meta: [
      { title: "Histórico de lançamentos — BolsoZen" },
      {
        name: "description",
        content: "Veja e filtre todos os seus gastos e receitas registrados.",
      },
      { property: "og:title", content: "Histórico de lançamentos — BolsoZen" },
      { property: "og:description", content: "Todos os seus gastos e receitas em um só lugar." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: History,
});

const RANGES = [
  { id: "today", label: "Hoje" },
  { id: "week", label: "7 dias" },
  { id: "month", label: "30 dias" },
] as const;

const KIND_FILTERS = [
  { id: "all", label: "Todos" },
  { id: "expense", label: "Despesas" },
  { id: "income", label: "Receitas" },
] as const;

type EditDraft = {
  id: string;
  kind: "income" | "expense";
  description: string;
  amount: string;
  category: string;
  occurred_at: string;
  parceled: boolean;
  cardId: string | null;
};

function History() {
  const { notify } = useNotificationSound();
  const [range, setRange] = useState<"today" | "week" | "month">("month");
  const [kindFilter, setKindFilter] = useState<"all" | "expense" | "income">("all");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [monthFilter, setMonthFilter] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  const [createOpen, setCreateOpen] = useState(false);
  const [newKind, setNewKind] = useState<"expense" | "income">("expense");
  const [newDescription, setNewDescription] = useState("");
  const [newAmount, setNewAmount] = useState("");
  const [newCategory, setNewCategory] = useState<string>("Outros");
  const [newDate, setNewDate] = useState(() => getLocalDateString());
  const [newPaymentMethod, setNewPaymentMethod] = useState<"" | "pix" | "cash" | "debit_card">("");

  const { user } = Route.useRouteContext();
  const storageKey = "bolsozen:pending-manual:" + user.id;
  const [pending, setPending] = useState<ManualTransaction | null>(null);
  const sending = useRef(false);
  useEffect(() => {
    try {
      const stored = manualTransactionSchema.safeParse(
        JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
      );
      setPending(stored.success ? stored.data : null);
    } catch {
      setPending(null);
    }
  }, [storageKey]);
  function remember(input: ManualTransaction | null) {
    setPending(input);
    try {
      if (input) sessionStorage.setItem(storageKey, JSON.stringify(input));
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* Storage can be disabled. Keep the operation in memory. */
    }
  }
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    description: string;
    amount: number;
  } | null>(null);

  const queryClient = useQueryClient();

  const fetchTransactions = useServerFn(listFinancialHistory);
  const createTx = useServerFn(createManualTransaction);
  const updateTx = useServerFn(updateManualTransaction);
  const removeTransaction = useServerFn(deleteTransaction);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.transactions });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
    void queryClient.invalidateQueries({ queryKey: queryKeys.budgets });
    void queryClient.invalidateQueries({ queryKey: queryKeys.creditCards });
    void queryClient.invalidateQueries({ queryKey: queryKeys.cardInvoice });
  };

  const {
    data: pages,
    isLoading,
    isError,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    initialPageParam: 0,
    queryKey: [
      ...queryKeys.transactions,
      range,
      debouncedSearch,
      kindFilter,
      categoryFilter,
      monthFilter,
    ],
    queryFn: ({ pageParam }) =>
      fetchTransactions({
        data: {
          offset: pageParam,
          range,
          search: debouncedSearch,
          kind: kindFilter,
          category: categoryFilter,
          ...(monthFilter ? { month: monthFilter } : {}),
        },
      }),
    getNextPageParam: (last, _pages, offset) =>
      last.items.length && offset + last.items.length < last.count
        ? offset + last.items.length
        : undefined,
  });

  const createMutation = useMutation({
    mutationFn: (data: ManualTransaction) => createTx({ data }),
    onSettled: () => {
      sending.current = false;
    },
    onSuccess: () => {
      remember(null);
      setCreateOpen(false);
      setNewDescription("");
      setNewAmount("");
      setNewCategory("Outros");
      setNewDate(getLocalDateString());
      setNewPaymentMethod("");
      toast.success("Lançamento registrado.");
      notify();
      invalidateAll();
    },
    onError: (error) => {
      setCreateOpen(false);
      invalidateAll();
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : "Não consegui confirmar o lançamento.",
      );
    },
  });
  function submitManual(retry?: ManualTransaction) {
    if (sending.current || (pending && !retry)) return;
    const input = manualTransactionSchema.safeParse(
      retry ?? {
        operationId: crypto.randomUUID(),
        kind: newKind,
        description: newDescription,
        amount: parseMoneyInput(newAmount),
        category: newCategory,
        occurred_at: newDate,
        payment_method: newKind === "expense" && newPaymentMethod ? newPaymentMethod : null,
      },
    );
    if (!input.success) {
      toast.error("Confira os campos. Use um valor positivo como 1.234,56.");
      return;
    }
    sending.current = true;
    remember(input.data);
    createMutation.mutate(input.data);
  }

  const updateMutation = useMutation({
    mutationFn: () => {
      if (!editDraft) throw new Error("Lançamento não selecionado.");
      const amount = parseMoneyInput(editDraft.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error("Informe um valor maior que zero.");
      }
      return updateTx({
        data: {
          id: editDraft.id,
          kind: editDraft.kind,
          description: editDraft.description.trim(),
          amount,
          category: editDraft.category,
          occurred_at: editDraft.occurred_at,
        },
      });
    },
    onSuccess: () => {
      setEditDraft(null);
      toast.success("Lançamento atualizado.");
      invalidateAll();
    },
    onError: (error) => {
      toast.error(
        error instanceof Error && error.message ? error.message : "Não consegui atualizar agora.",
      );
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeTransaction({ data: { id } }),
    onSuccess: () => {
      setPendingDelete(null);
      toast.success("Registro apagado");
      invalidateAll();
    },
    onError: () => {
      setPendingDelete(null);
      toast.error("Não consegui apagar agora.");
    },
  });

  const first = pages?.pages[0];
  const changed = pages?.pages.some(
    (page) =>
      page.revision !== first?.revision || page.count !== first.count || page.total !== first.total,
  );
  const data = changed ? undefined : pages?.pages.flatMap((page) => page.items);
  const total = changed ? undefined : first?.total;

  return (
    <AppShell
      title="Histórico"
      subtitle="Tudo o que você registrou"
      action={
        <Button
          type="button"
          disabled={!!pending || createMutation.isPending}
          onClick={() => {
            setNewDate(getLocalDateString());
            setCreateOpen(true);
          }}
          className="h-11 rounded-2xl surface-calm px-4 text-sm font-bold text-primary-foreground shadow-zen transition-transform hover:scale-[1.02] active:scale-95 motion-reduce:transform-none"
        >
          <Plus className="h-4 w-4" aria-hidden />
          <span>Novo</span>
        </Button>
      }
    >
      {pending && !createMutation.isPending && (
        <section role="alert" className="zen-card mb-4 space-y-3 p-4 text-sm">
          <p className="font-semibold">Lançamento sem confirmação</p>
          <p className="break-words">
            {pending.description} · {formatMoney(pending.amount)} ·{" "}
            {pending.occurred_at.split("-").reverse().join("/")}
          </p>
          <p>Confira o Histórico. Repetir usa o mesmo código e evita duplicar o lançamento.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => submitManual(pending)}>
              Confirmar o mesmo lançamento
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                remember(null);
                setNewDescription("");
                setNewAmount("");
                invalidateAll();
              }}
            >
              Já conferi, encerrar tentativa
            </Button>
          </div>
        </section>
      )}
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Buscar no histórico"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Buscar por descrição ou categoria"
          className="h-12 rounded-2xl bg-card pl-11 pr-4 shadow-none"
        />
      </div>

      <div className="mt-3 flex gap-2">
        {RANGES.map((item) => {
          const active = !monthFilter && range === item.id;
          return (
            <Button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setMonthFilter("");
                setRange(item.id);
              }}
              variant={active ? "default" : "outline"}
              className={`h-10 flex-1 rounded-full text-sm font-semibold ${
                active ? "" : "bg-card text-muted-foreground shadow-none"
              }`}
            >
              {item.label}
            </Button>
          );
        })}
      </div>

      <div className="mt-2.5 grid min-w-0 gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-center">
        <div className="flex flex-wrap gap-1.5">
          {KIND_FILTERS.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              aria-pressed={kindFilter === item.id}
              onClick={() => setKindFilter(item.id)}
              variant={kindFilter === item.id ? "secondary" : "ghost"}
              className="h-9 rounded-full px-3 text-xs font-semibold"
            >
              {item.label}
            </Button>
          ))}
        </div>

        <select
          aria-label="Filtrar por categoria"
          value={categoryFilter}
          onChange={(event) => setCategoryFilter(event.target.value)}
          className="h-9 w-full min-w-0 rounded-xl border border-input bg-card px-3 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">Todas as categorias</option>
          {CATEGORIES.map((category) => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
          <option value="Pagamento de fatura">Pagamento de fatura</option>
        </select>

        <div className="flex min-w-0 items-center gap-1">
          <Input
            type="month"
            aria-label="Filtrar por mês"
            value={monthFilter}
            onChange={(event) => setMonthFilter(event.target.value)}
            className="h-9 min-w-0 flex-1 rounded-xl bg-card px-2.5 text-xs shadow-none sm:w-36 sm:flex-none"
          />
          {monthFilter ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Limpar filtro de mês"
              onClick={() => setMonthFilter("")}
              className="h-9 w-9 shrink-0 rounded-xl"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          ) : null}
        </div>
      </div>

      <p className="mt-4 px-1 text-sm text-muted-foreground">
        Saldo do período:{" "}
        <span className="font-semibold tabular-nums text-foreground">
          {total === undefined ? "—" : formatMoney(total)}
        </span>
      </p>

      <ul className="zen-card mt-3 divide-y divide-border">
        {isLoading ? (
          [0, 1, 2, 3].map((item) => (
            <li key={item} className="flex items-center gap-3 p-4">
              <div className="h-10 w-10 shrink-0 animate-pulse rounded-2xl bg-muted" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-1/2 animate-pulse rounded bg-muted" />
                <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
              </div>
              <div className="h-4 w-16 animate-pulse rounded bg-muted" />
            </li>
          ))
        ) : changed ? (
          <li role="status" className="p-4">
            O histórico mudou durante a consulta.{" "}
            <Button
              onClick={() => void queryClient.resetQueries({ queryKey: queryKeys.transactions })}
            >
              Atualizar histórico
            </Button>
          </li>
        ) : isError && !data ? (
          <li className="p-4">
            Falha ao consultar o histórico.{" "}
            <Button onClick={() => void refetch()}>Tentar novamente</Button>
          </li>
        ) : (data ?? []).length === 0 ? (
          <li className="p-6 text-center text-sm text-muted-foreground">
            Nenhum registro encontrado para este filtro.
          </li>
        ) : (
          (data ?? []).map((item) =>
            item.historyType === "card_settlement" ? (
              <li
                key={item.id}
                className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 p-3 sm:gap-3 sm:p-4"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
                  <Wallet className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{item.description}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    Pago em {formatDate(item.payment_date)} · Vencimento{" "}
                    {formatDate(item.billing_due_date)}
                  </p>
                </div>
                <span className="shrink-0 text-right text-xs font-semibold tabular-nums sm:text-sm">
                  -{formatMoney(Number(item.amount))} no caixa
                </span>
              </li>
            ) : (
              <li
                key={item.id}
                className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 p-3 transition-colors hover:bg-muted/40 sm:gap-3 sm:p-4"
              >
                <span
                  className={`grid h-10 w-10 shrink-0 place-items-center rounded-2xl ${
                    item.kind === "income"
                      ? "bg-secondary text-primary"
                      : "bg-muted text-foreground"
                  }`}
                >
                  {item.kind === "income" ? (
                    <TrendingUp className="h-5 w-5" />
                  ) : (
                    <CategoryIcon category={item.category} className="h-5 w-5" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{item.description}</p>
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="truncate">
                      {item.category} · {formatDate(item.occurred_at)}
                    </span>
                    {item.parceled && item.installment_total ? (
                      <span
                        aria-label={`Parcela ${item.installment_number ?? 1} de ${item.installment_total}`}
                        className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold tabular-nums text-foreground/70"
                      >
                        💳 {item.installment_number ?? 1}/{item.installment_total}
                      </span>
                    ) : item.recurrence_label ? (
                      <span
                        aria-label={`Gasto recorrente: ${item.recurrence_label}`}
                        className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-foreground/70"
                      >
                        🔁 {item.recurrence_label}
                      </span>
                    ) : null}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-semibold tabular-nums">
                  {item.kind === "income" ? "+" : "-"}
                  {formatMoney(Number(item.amount))}
                </span>
                <div className="flex shrink-0 items-center">
                  <Button
                    type="button"
                    aria-label={`Editar ${item.description}`}
                    onClick={() =>
                      setEditDraft({
                        id: item.id,
                        kind: item.kind === "income" ? "income" : "expense",
                        description: item.description,
                        amount: String(item.amount).replace(".", ","),
                        category: item.category,
                        occurred_at: item.occurred_at,
                        parceled: Boolean(item.parceled),
                        cardId: item.card_id ?? null,
                      })
                    }
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 rounded-xl text-muted-foreground hover:text-foreground sm:h-9 sm:w-9"
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    aria-label={`Apagar ${item.description}`}
                    onClick={() =>
                      setPendingDelete({
                        id: item.id,
                        description: item.description,
                        amount: Number(item.amount),
                      })
                    }
                    disabled={remove.isPending}
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 rounded-xl text-muted-foreground hover:text-destructive sm:h-9 sm:w-9"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ),
          )
        )}
      </ul>
      {!changed && hasNextPage && (
        <Button
          className="mt-3 w-full"
          disabled={isFetchingNextPage}
          onClick={() => void fetchNextPage()}
        >
          {isFetchingNextPage
            ? "Carregando…"
            : isError
              ? "Tentar carregar mais uma vez"
              : "Carregar mais"}
        </Button>
      )}

      <Dialog
        open={createOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen && !createMutation.isPending) setCreateOpen(false);
        }}
      >
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Novo lançamento</DialogTitle>
            <DialogDescription>
              Registre rapidamente uma receita ou despesa avulsa.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submitManual();
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={newKind === "expense" ? "default" : "outline"}
                onClick={() => {
                  setNewKind("expense");
                  if (newCategory === "Salário") setNewCategory("Outros");
                }}
                className="rounded-xl"
              >
                Despesa
              </Button>
              <Button
                type="button"
                variant={newKind === "income" ? "default" : "outline"}
                onClick={() => {
                  setNewKind("income");
                  setNewCategory("Salário");
                }}
                className="rounded-xl"
              >
                Receita
              </Button>
            </div>
            <label className="block space-y-1.5">
              <span className="text-sm font-semibold">Descrição</span>
              <Input
                value={newDescription}
                onChange={(event) => setNewDescription(event.target.value)}
                placeholder="Ex: Mercado da semana"
                required
                className="h-11 rounded-2xl"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold">Valor (R$)</span>
                <Input
                  value={newAmount}
                  onChange={(event) => setNewAmount(event.target.value)}
                  inputMode="decimal"
                  placeholder="45,00"
                  required
                  className="h-11 rounded-2xl"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold">Data</span>
                <Input
                  type="date"
                  value={newDate}
                  onChange={(event) => setNewDate(event.target.value)}
                  required
                  className="h-11 rounded-2xl"
                />
              </label>
            </div>
            <label className="block space-y-1.5">
              <span className="text-sm font-semibold">Categoria</span>
              <select
                value={newCategory}
                onChange={(event) => setNewCategory(event.target.value)}
                className="h-11 w-full rounded-2xl border border-input bg-background px-3 text-sm"
              >
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </label>
            {newKind === "expense" ? (
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold">Forma de pagamento (opcional)</span>
                <select
                  value={newPaymentMethod}
                  onChange={(event) =>
                    setNewPaymentMethod(event.target.value as "" | "pix" | "cash" | "debit_card")
                  }
                  className="h-11 w-full rounded-2xl border border-input bg-background px-3 text-sm"
                >
                  <option value="">Não informar</option>
                  <option value="pix">Pix</option>
                  <option value="debit_card">Débito</option>
                  <option value="cash">Dinheiro</option>
                </select>
              </label>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                disabled={createMutation.isPending}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Salvando..." : "Salvar"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={editDraft !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !updateMutation.isPending) setEditDraft(null);
        }}
      >
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Editar lançamento</DialogTitle>
            <DialogDescription>
              {editDraft?.parceled
                ? "Em compras parceladas, apenas descrição, categoria e data podem ser alteradas."
                : "Ajuste os dados do lançamento."}
            </DialogDescription>
          </DialogHeader>
          {editDraft ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                updateMutation.mutate();
              }}
              className="space-y-3"
            >
              {!editDraft.parceled && !editDraft.cardId ? (
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={editDraft.kind === "expense" ? "default" : "outline"}
                    onClick={() => setEditDraft({ ...editDraft, kind: "expense" })}
                    className="rounded-xl"
                  >
                    Despesa
                  </Button>
                  <Button
                    type="button"
                    variant={editDraft.kind === "income" ? "default" : "outline"}
                    onClick={() => setEditDraft({ ...editDraft, kind: "income" })}
                    className="rounded-xl"
                  >
                    Receita
                  </Button>
                </div>
              ) : null}
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold">Descrição</span>
                <Input
                  value={editDraft.description}
                  onChange={(event) =>
                    setEditDraft({ ...editDraft, description: event.target.value })
                  }
                  required
                  className="h-11 rounded-2xl"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-sm font-semibold">Valor (R$)</span>
                  <Input
                    value={editDraft.amount}
                    onChange={(event) => setEditDraft({ ...editDraft, amount: event.target.value })}
                    inputMode="decimal"
                    disabled={editDraft.parceled}
                    required
                    className="h-11 rounded-2xl"
                  />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-semibold">Data</span>
                  <Input
                    type="date"
                    value={editDraft.occurred_at}
                    onChange={(event) =>
                      setEditDraft({ ...editDraft, occurred_at: event.target.value })
                    }
                    required
                    className="h-11 rounded-2xl"
                  />
                </label>
              </div>
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold">Categoria</span>
                <select
                  value={editDraft.category}
                  onChange={(event) => setEditDraft({ ...editDraft, category: event.target.value })}
                  className="h-11 w-full rounded-2xl border border-input bg-background px-3 text-sm"
                >
                  {!(CATEGORIES as readonly string[]).includes(editDraft.category) ? (
                    <option value={editDraft.category}>{editDraft.category}</option>
                  ) : null}
                  {CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </label>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditDraft(null)}
                  disabled={updateMutation.isPending}
                >
                  Cancelar
                </Button>
                <Button type="submit" disabled={updateMutation.isPending}>
                  {updateMutation.isPending ? "Salvando..." : "Salvar alterações"}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !remove.isPending) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Apagar lançamento?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete
                ? `Tem certeza que deseja apagar "${pendingDelete.description}" (${formatMoney(pendingDelete.amount)})? Essa ação não pode ser desfeita.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={!pendingDelete || remove.isPending}
              onClick={() => {
                if (pendingDelete) remove.mutate(pendingDelete.id);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {remove.isPending ? "Apagando..." : "Apagar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
