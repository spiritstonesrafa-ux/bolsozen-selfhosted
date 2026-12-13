import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Search, Trash2, TrendingUp, Wallet } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { deleteTransaction, listFinancialHistory } from "@/lib/finance.functions";
import { formatDate, formatMoney } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { CategoryIcon } from "@/lib/category-icons";
import { toast } from "sonner";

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

function History() {
  const [range, setRange] = useState<"today" | "week" | "month">("month");
  const [search, setSearch] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    description: string;
    amount: number;
  } | null>(null);
  const queryClient = useQueryClient();

  const fetchTransactions = useServerFn(listFinancialHistory);
  const removeTransaction = useServerFn(deleteTransaction);

  const { data, isLoading } = useQuery({
    queryKey: [...queryKeys.transactions, range, search],
    queryFn: () => fetchTransactions({ data: { range, search } }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => removeTransaction({ data: { id } }),
    onSuccess: () => {
      setPendingDelete(null);
      toast.success("Registro apagado");
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions });
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
      queryClient.invalidateQueries({ queryKey: queryKeys.budgets });
      queryClient.invalidateQueries({ queryKey: queryKeys.creditCards });
      queryClient.invalidateQueries({ queryKey: queryKeys.cardInvoice });
    },
    onError: () => {
      setPendingDelete(null);
      toast.error("Não consegui apagar agora.");
    },
  });

  const total = (data ?? []).reduce((sum, item) => {
    if (item.historyType === "card_settlement") return sum;
    return sum + (item.kind === "income" ? Number(item.amount) : -Number(item.amount));
  }, 0);

  return (
    <AppShell title="Histórico" subtitle="Tudo o que você registrou">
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
        {RANGES.map((item) => (
          <Button
            key={item.id}
            type="button"
            aria-pressed={range === item.id}
            onClick={() => setRange(item.id)}
            variant={range === item.id ? "default" : "outline"}
            className={`h-11 flex-1 rounded-full text-sm font-semibold ${
              range === item.id ? "" : "bg-card text-muted-foreground shadow-none"
            }`}
          >
            {item.label}
          </Button>
        ))}
      </div>

      <p className="mt-4 px-1 text-sm text-muted-foreground">
        Saldo do período:{" "}
        <span className="font-semibold tabular-nums text-foreground">{formatMoney(total)}</span>
      </p>

      <ul className="zen-card mt-3 divide-y divide-border">
        {isLoading ? (
          <li className="p-6 text-center text-sm text-muted-foreground">Carregando...</li>
        ) : (data ?? []).length === 0 ? (
          <li className="p-6 text-center text-sm text-muted-foreground">
            Nenhum registro por aqui ainda.
          </li>
        ) : (
          (data ?? []).map((item) =>
            item.historyType === "card_settlement" ? (
              <li
                key={item.id}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 p-4"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
                  <Wallet className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{item.description}</p>
                  <p className="text-xs text-muted-foreground">
                    Vencimento {formatDate(item.billing_due_date)} · Pagamento de fatura
                  </p>
                </div>
                <span className="shrink-0 text-sm font-semibold tabular-nums">
                  -{formatMoney(Number(item.amount))} no caixa
                </span>
              </li>
            ) : (
              <li
                key={item.id}
                className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-3 p-4 transition-colors hover:bg-muted/40"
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
                  className="shrink-0 rounded-xl text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ),
          )
        )}
      </ul>
      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setPendingDelete(null);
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
