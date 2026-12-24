import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  ArrowRight,
  CreditCard,
  Pencil,
  PiggyBank,
  Plus,
  RotateCcw,
  Snowflake,
  TriangleAlert,
} from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getCardBudgetsPageData,
  createCard,
  removeCardBudget,
  renameCard,
  saveCardBudget,
  setCardActive,
} from "@/lib/card-budget.functions";
import { getBudgetsPageData } from "@/lib/budget.functions";
import { updateOwnedCreditCardCycle } from "@/lib/credit-card.functions";
import { parseCardCycleDay } from "@/lib/card-cycle-ui";
import { CategoryIcon } from "@/lib/category-icons";
import { formatMoney, parseMoneyInput } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/orcamentos")({
  validateSearch: z.object({
    tab: z.enum(["categories", "cards"]).optional(),
  }),
  head: () => ({
    meta: [
      { title: "Orçamentos — BolsoZen" },
      { name: "description", content: "Acompanhe seus limites mensais por categoria e cartão." },
    ],
  }),
  component: BudgetsPage,
});

function monthLabel(periodStart: string): string {
  return new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(
    new Date(periodStart + "T12:00:00"),
  );
}

function formatCardDate(value: string): string {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "long" }).format(
    new Date(`${value}T12:00:00`),
  );
}

function statusLabel(status: "normal" | "attention" | "reached" | "exceeded"): string {
  return status === "reached"
    ? "Limite atingido"
    : status === "exceeded"
      ? "Excedido"
      : status === "attention"
        ? "Atenção"
        : "Normal";
}

function parseMoney(value: string): number {
  return parseMoneyInput(value);
}

function cycleValidationMessage(closingDay: string, dueDay: string): string | null {
  for (const value of [closingDay, dueDay]) {
    if (!value.trim()) continue;
    try {
      parseCardCycleDay(value);
    } catch {
      return "Informe dias inteiros entre 1 e 31.";
    }
  }
  return null;
}

function errorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("CARD_NAME_DUPLICATE") || message.includes("já possui um cartão"))
    return "Você já possui um cartão com esse nome.";
  if (message.includes("Cartão criado, mas")) return message;
  if (message.includes("CARD_INACTIVE") || message.includes("desativado"))
    return "Este cartão está desativado e não pode receber um novo orçamento.";
  if (message.includes("INVALID_CARD_BUDGET") || message.includes("positivo"))
    return "Informe um orçamento mensal positivo.";
  return fallback;
}

function BudgetsPage() {
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const routeSearch = Route.useSearch();
  const fetchCategoryBudgets = useServerFn(getBudgetsPageData);
  const fetchCardBudgets = useServerFn(getCardBudgetsPageData);
  const create = useServerFn(createCard);
  const rename = useServerFn(renameCard);
  const setActive = useServerFn(setCardActive);
  const saveBudget = useServerFn(saveCardBudget);
  const updateCycle = useServerFn(updateOwnedCreditCardCycle);
  const removeBudget = useServerFn(removeCardBudget);
  const [tab, setTab] = useState<string>(routeSearch.tab ?? "categories");

  useEffect(() => {
    setTab(routeSearch.tab ?? "categories");
  }, [routeSearch.tab]);
  const [dialog, setDialog] = useState<"card" | "rename" | "budget" | null>(null);
  const [selectedCard, setSelectedCard] = useState<CardView | null>(null);
  const [name, setName] = useState("");
  const [limit, setLimit] = useState("");
  const [closingDay, setClosingDay] = useState("");
  const [dueDay, setDueDay] = useState("");
  const [confirm, setConfirm] = useState<"deactivate" | "delete-budget" | null>(null);

  const categoryQuery = useQuery({
    queryKey: queryKeys.budgetsCurrent,
    queryFn: () => fetchCategoryBudgets(),
  });
  const cardsQuery = useQuery({
    queryKey: queryKeys.cardBudgetsCurrentMonth,
    queryFn: () => fetchCardBudgets(),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.budgetsCurrent });
    void queryClient.invalidateQueries({ queryKey: queryKeys.cardBudgetsCurrentMonth });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
    void queryClient.invalidateQueries({ queryKey: queryKeys.cardInvoice });
    void queryClient.invalidateQueries({ queryKey: queryKeys.creditCards });
  };
  const closeDialog = () => {
    setDialog(null);
    setSelectedCard(null);
    setName("");
    setLimit("");
    setClosingDay("");
    setDueDay("");
  };

  const cardMutation = useMutation({
    mutationFn: () =>
      create({
        data: {
          name: name.trim(),
          limitAmount: limit.trim() ? parseMoney(limit) : null,
          closingDay: parseCardCycleDay(closingDay),
          dueDay: parseCardCycleDay(dueDay),
        },
      }),
    onSuccess: () => {
      closeDialog();
      refresh();
      toast.success("Cartão adicionado.");
    },
    onError: (error) => {
      if (error instanceof Error && error.message.includes("Cartão criado, mas")) refresh();
      toast.error(errorMessage(error, "Não consegui adicionar o cartão agora."));
    },
  });
  const renameMutation = useMutation({
    mutationFn: async () => {
      const card = selectedCard!;
      const result = await rename({ data: { id: card.id, name: name.trim() } });
      await updateCycle({
        data: {
          cardId: card.id,
          closingDay: parseCardCycleDay(closingDay),
          dueDay: parseCardCycleDay(dueDay),
        },
      });
      return result;
    },
    onSuccess: () => {
      closeDialog();
      refresh();
      toast.success("Cartão atualizado.");
    },
    onError: (error) => {
      refresh();
      toast.error(errorMessage(error, "Não consegui atualizar o cartão agora."));
    },
  });
  const activeMutation = useMutation({
    mutationFn: (variables: { id: string; active: boolean }) => setActive({ data: variables }),
    onSuccess: (result) => {
      setConfirm(null);
      refresh();
      if (!result.card.active && result.activeCommitmentsCount > 0)
        toast.success(
          `Cartão desativado. ${result.activeCommitmentsCount} compromisso(s) ativo(s) precisam de atenção.`,
        );
      else toast.success(result.card.active ? "Cartão reativado." : "Cartão desativado.");
    },
    onError: (error) => {
      setConfirm(null);
      toast.error(errorMessage(error, "Não consegui alterar o cartão agora."));
    },
  });
  const budgetMutation = useMutation({
    mutationFn: () =>
      saveBudget({ data: { cardId: selectedCard!.id, limitAmount: parseMoney(limit) } }),
    onSuccess: () => {
      closeDialog();
      refresh();
      toast.success("Orçamento salvo.");
    },
    onError: (error) => toast.error(errorMessage(error, "Não consegui salvar o orçamento agora.")),
  });
  const deleteBudgetMutation = useMutation({
    mutationFn: (id: string) => removeBudget({ data: { id } }),
    onSuccess: () => {
      setConfirm(null);
      refresh();
      toast.success("Orçamento removido.");
    },
    onError: () => {
      setConfirm(null);
      toast.error("Não consegui remover o orçamento agora.");
    },
  });

  const loading = categoryQuery.isLoading || cardsQuery.isLoading;
  const failed = categoryQuery.isError || cardsQuery.isError;
  const cards = cardsQuery.data?.cards ?? [];

  return (
    <AppShell
      title="Orçamentos"
      subtitle="Organize seus limites mensais por categoria e cartão"
      wide
    >
      {loading ? (
        <LoadingState />
      ) : failed ? (
        <div className="zen-card mt-4 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            Não consegui carregar seus orçamentos agora. Tente novamente em instantes.
          </p>
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value);
            void navigate({
              search: value === "cards" ? { tab: "cards" } : {},
              replace: true,
            });
          }}
          className="mt-2"
        >
          <TabsList className="grid h-11 w-full max-w-md grid-cols-2 rounded-2xl p-1">
            <TabsTrigger value="categories" className="rounded-xl">
              Categorias
            </TabsTrigger>
            <TabsTrigger value="cards" className="rounded-xl">
              Cartões
            </TabsTrigger>
          </TabsList>
          <TabsContent value="categories">
            <CategoryBudgets data={categoryQuery.data!} />
          </TabsContent>
          <TabsContent value="cards">
            <section className="mt-3 space-y-4" aria-label="Orçamentos por cartão">
              <div className="flex flex-col gap-3 rounded-3xl border border-primary/15 bg-primary/5 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-primary">
                    Orçamentos por cartão
                  </p>
                  <h2 className="mt-1 text-xl font-semibold">Como está seu mês?</h2>
                  <p className="mt-1 max-w-xl text-sm text-muted-foreground">
                    Use apenas um nome ou apelido para identificar cada cartão. Este é seu orçamento
                    pessoal, não o limite bancário.
                  </p>
                </div>
                <Button
                  type="button"
                  onClick={() => setDialog("card")}
                  className="w-full rounded-full sm:w-auto"
                >
                  <Plus className="h-4 w-4" />
                  Adicionar cartão
                </Button>
              </div>
              {!cards.length ? (
                <EmptyCards onAdd={() => setDialog("card")} />
              ) : (
                <div className="grid gap-4 md:grid-cols-2">
                  {cards
                    .filter((card) => card.active)
                    .map((card) => (
                      <CardBudgetCard
                        key={card.id}
                        card={card}
                        onRename={() => {
                          setSelectedCard(card);
                          setName(card.name);
                          setClosingDay(card.closingDay == null ? "" : String(card.closingDay));
                          setDueDay(card.dueDay == null ? "" : String(card.dueDay));
                          setDialog("rename");
                        }}
                        onBudget={() => {
                          setSelectedCard(card);
                          setLimit(
                            card.budget ? String(card.budget.limitAmount).replace(".", ",") : "",
                          );
                          setDialog("budget");
                        }}
                        onDeactivate={() => {
                          setSelectedCard(card);
                          setConfirm("deactivate");
                        }}
                        onDeleteBudget={() => {
                          if (card.budget) {
                            setSelectedCard(card);
                            setConfirm("delete-budget");
                          }
                        }}
                      />
                    ))}
                </div>
              )}
              {cards.some((card) => !card.active) ? (
                <InactiveCards
                  cards={cards.filter((card) => !card.active)}
                  onReactivate={(id) => activeMutation.mutate({ id, active: true })}
                  busy={activeMutation.isPending}
                />
              ) : null}
            </section>
          </TabsContent>
        </Tabs>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <DialogContent className="max-w-md rounded-3xl sm:rounded-3xl">
          <DialogHeader>
            <DialogTitle>
              {dialog === "card"
                ? "Adicionar cartão"
                : dialog === "rename"
                  ? "Editar cartão"
                  : "Orçamento mensal"}
            </DialogTitle>
            <DialogDescription>
              {dialog === "budget"
                ? "Defina o quanto você quer reservar para este cartão neste mês."
                : "Guarde somente um nome ou apelido. Nenhum dado bancário é necessário."}
            </DialogDescription>
          </DialogHeader>
          {dialog === "rename" || dialog === "card" ? (
            <div className="space-y-2">
              <Label htmlFor="card-name">Nome ou apelido</Label>
              <Input
                id="card-name"
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Ex.: Nubank"
                maxLength={60}
                className="h-11 rounded-2xl"
              />
            </div>
          ) : null}
          {dialog === "card" || dialog === "budget" ? (
            <div className="space-y-2">
              <Label htmlFor="card-limit">
                Orçamento mensal{" "}
                <span className="font-normal text-muted-foreground">(opcional)</span>
              </Label>
              <Input
                id="card-limit"
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
                inputMode="decimal"
                placeholder="Ex.: 1.500,00"
                className="h-11 rounded-2xl"
              />
              <span className="block text-xs text-muted-foreground">
                Você pode criar o cartão sem orçamento e definir depois.
              </span>
            </div>
          ) : null}
          {dialog === "card" || dialog === "rename" ? (
            <fieldset className="space-y-3 rounded-2xl border border-border/70 p-4">
              <legend className="px-1 text-sm font-semibold">Ciclo da fatura</legend>
              <p className="text-xs text-muted-foreground">
                Opcional. Informe os dias de fechamento e vencimento para o BolsoZen calcular a
                fatura.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="card-closing-day">Fecha dia</Label>
                  <Input
                    id="card-closing-day"
                    value={closingDay}
                    onChange={(event) => setClosingDay(event.target.value)}
                    inputMode="numeric"
                    type="text"
                    pattern="[0-9]*"
                    placeholder="Ex.: 20"
                    aria-describedby="card-cycle-help"
                    className="h-11 rounded-2xl"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="card-due-day">Vence dia</Label>
                  <Input
                    id="card-due-day"
                    value={dueDay}
                    onChange={(event) => setDueDay(event.target.value)}
                    inputMode="numeric"
                    type="text"
                    pattern="[0-9]*"
                    placeholder="Ex.: 28"
                    aria-describedby="card-cycle-help"
                    className="h-11 rounded-2xl"
                  />
                </div>
              </div>
              <p id="card-cycle-help" className="text-xs text-muted-foreground">
                Dias de 1 a 31. Deixe vazio quando não quiser informar.
              </p>
              {Boolean(closingDay.trim()) !== Boolean(dueDay.trim()) ? (
                <p className="text-xs text-amber-700 dark:text-amber-300" role="status">
                  Ciclo incompleto. Informe fechamento e vencimento para o BolsoZen calcular
                  automaticamente a fatura.
                </p>
              ) : null}
              {cycleValidationMessage(closingDay, dueDay) ? (
                <p className="text-xs text-destructive" role="alert">
                  {cycleValidationMessage(closingDay, dueDay)}
                </p>
              ) : null}
            </fieldset>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeDialog} className="rounded-full">
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={
                dialog === "card"
                  ? cardMutation.isPending ||
                    !name.trim() ||
                    Boolean(cycleValidationMessage(closingDay, dueDay))
                  : dialog === "rename"
                    ? renameMutation.isPending ||
                      !name.trim() ||
                      Boolean(cycleValidationMessage(closingDay, dueDay))
                    : budgetMutation.isPending || !(parseMoney(limit) > 0)
              }
              onClick={() =>
                dialog === "card"
                  ? cardMutation.mutate()
                  : dialog === "rename"
                    ? renameMutation.mutate()
                    : budgetMutation.mutate()
              }
              className="rounded-full"
            >
              {cardMutation.isPending || renameMutation.isPending || budgetMutation.isPending
                ? "Salvando…"
                : "Salvar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <AlertDialogContent className="rounded-3xl">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "delete-budget" ? "Remover orçamento?" : "Desativar cartão?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "delete-budget"
                ? "Somente o orçamento deste mês será removido. O cartão e seus lançamentos continuam intactos."
                : "O cartão ficará disponível no histórico, mas não poderá ser usado em novos gastos. Compromissos existentes não serão alterados."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={activeMutation.isPending || deleteBudgetMutation.isPending}
            >
              Cancelar
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={activeMutation.isPending || deleteBudgetMutation.isPending}
              onClick={() =>
                confirm === "delete-budget" && selectedCard?.budget
                  ? deleteBudgetMutation.mutate(selectedCard.budget.id)
                  : selectedCard && activeMutation.mutate({ id: selectedCard.id, active: false })
              }
            >
              {activeMutation.isPending || deleteBudgetMutation.isPending
                ? "Aguarde…"
                : confirm === "delete-budget"
                  ? "Remover orçamento"
                  : "Desativar cartão"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}

function LoadingState() {
  return (
    <div className="mt-4 space-y-3" aria-label="Carregando orçamentos">
      <div className="h-24 animate-pulse rounded-3xl bg-muted" />
      <div className="h-40 animate-pulse rounded-3xl bg-muted" />
    </div>
  );
}

function EmptyCards({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="zen-card mt-4 flex flex-col items-center p-8 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <CreditCard className="h-7 w-7" aria-hidden />
      </div>
      <h3 className="mt-4 text-lg font-semibold">Você ainda não cadastrou nenhum cartão.</h3>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        Cadastre seus cartões para acompanhar quanto está usando em cada um.
      </p>
      <Button type="button" onClick={onAdd} className="mt-5 rounded-full">
        <Plus className="h-4 w-4" />
        Adicionar cartão
      </Button>
    </div>
  );
}

type CardView = {
  id: string;
  name: string;
  active: boolean;
  closingDay: number | null;
  dueDay: number | null;
  invoiceBillingDueDate: string | null;
  spentAmount: number;
  budget: {
    id: string;
    limitAmount: number;
    spentAmount: number;
    remainingAmount: number;
    overAmount: number;
    percentageUsed: number;
  } | null;
};

function CardBudgetCard({
  card,
  onRename,
  onBudget,
  onDeactivate,
  onDeleteBudget,
}: {
  card: CardView;
  onRename: () => void;
  onBudget: () => void;
  onDeactivate: () => void;
  onDeleteBudget: () => void;
}) {
  const budget = card.budget;
  const spent = budget?.spentAmount ?? card.spentAmount;
  const percentage = budget?.percentageUsed ?? 0;
  const exceeded = budget ? budget.overAmount > 0 : false;
  return (
    <article className="zen-card p-5" data-testid="card-budget-card">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <CreditCard className="h-5 w-5" aria-hidden />
          </div>
          <div className="min-w-0">
            <h3 className="truncate text-lg font-semibold">{card.name}</h3>
            <p className="text-xs text-muted-foreground">Ativo</p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          onClick={onRename}
          aria-label={`Editar ${card.name}`}
        >
          <Pencil className="h-4 w-4" />
        </Button>
      </div>
      {budget ? (
        <>
          <p className="mt-5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Orçamento pessoal mensal
          </p>
          <div className="mt-2 flex items-end justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              <strong className="text-base text-foreground">{formatMoney(spent)}</strong> de{" "}
              {formatMoney(budget.limitAmount)}
            </p>
            <span
              className={cn("text-sm font-bold", exceeded ? "text-destructive" : "text-primary")}
            >
              {percentage.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%
            </span>
          </div>
          <Progress
            value={Math.min(Math.max(percentage, 0), 100)}
            className="mt-2 h-3"
            aria-label={`Uso do orçamento de ${card.name}`}
          />
          {exceeded ? (
            <p className="mt-3 flex items-center gap-1.5 text-sm font-semibold text-destructive">
              <TriangleAlert className="h-4 w-4" aria-hidden />
              {formatMoney(budget.overAmount)} acima do orçamento
            </p>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              {formatMoney(budget.remainingAmount)} disponíveis
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onBudget}
              className="rounded-full"
            >
              Editar orçamento
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onDeleteBudget}
              className="rounded-full text-muted-foreground"
            >
              Remover orçamento
            </Button>
          </div>
        </>
      ) : (
        <div className="mt-5 rounded-2xl bg-muted/50 p-4">
          <p className="font-semibold">Orçamento pessoal mensal</p>
          <p className="mt-1 font-semibold">Sem orçamento definido</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Gasto neste mês: {formatMoney(spent)}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onBudget}
            className="mt-3 rounded-full"
          >
            Definir orçamento
          </Button>
        </div>
      )}
      <div className="mt-5 rounded-2xl border border-primary/15 bg-primary/5 p-4">
        <p className="text-sm font-semibold">Ciclo da fatura</p>
        {card.closingDay != null && card.dueDay != null ? (
          <div className="mt-2 grid grid-cols-2 gap-2 text-sm text-muted-foreground">
            <span>Fecha dia {card.closingDay}</span>
            <span>Vence dia {card.dueDay}</span>
          </div>
        ) : card.closingDay != null || card.dueDay != null ? (
          <>
            <div className="mt-2 grid grid-cols-2 gap-2 text-sm text-muted-foreground">
              <span>
                Fecha: {card.closingDay == null ? "não informado" : `dia ${card.closingDay}`}
              </span>
              <span>Vence: {card.dueDay == null ? "não informado" : `dia ${card.dueDay}`}</span>
            </div>
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Ciclo incompleto</p>
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Não configurado</p>
        )}
      </div>
      {card.invoiceBillingDueDate ? (
        <Button
          asChild
          variant="outline"
          size="sm"
          className="mt-4 w-full rounded-full"
          aria-label={`Ver fatura do ${card.name} com vencimento em ${formatCardDate(card.invoiceBillingDueDate)}`}
        >
          <Link
            to="/cartoes/$cardId/faturas/$billingDueDate"
            params={{ cardId: card.id, billingDueDate: card.invoiceBillingDueDate }}
          >
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
            Ver fatura
          </Link>
        </Button>
      ) : (
        <p className="mt-4 text-xs text-muted-foreground">Fatura sem ciclo configurado.</p>
      )}
      <button
        type="button"
        onClick={onDeactivate}
        className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        <Snowflake className="h-3.5 w-3.5" aria-hidden />
        Desativar cartão
      </button>
    </article>
  );
}

function InactiveCards({
  cards,
  onReactivate,
  busy,
}: {
  cards: CardView[];
  onReactivate: (id: string) => void;
  busy: boolean;
}) {
  return (
    <section className="mt-8" aria-label="Cartões desativados">
      <div className="mb-3 flex items-center gap-2">
        <Snowflake className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="text-sm font-semibold">Cartões desativados</h2>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {cards.map((card) => (
          <div
            key={card.id}
            className="flex items-center justify-between gap-3 rounded-2xl border border-dashed p-4"
          >
            <div>
              <p className="font-semibold">{card.name}</p>
              <p className="text-xs text-muted-foreground">Desativado · histórico preservado</p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              {card.invoiceBillingDueDate ? (
                <Button
                  asChild
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="rounded-full"
                  aria-label={`Ver fatura do ${card.name} com vencimento em ${formatCardDate(card.invoiceBillingDueDate)}`}
                >
                  <Link
                    to="/cartoes/$cardId/faturas/$billingDueDate"
                    params={{ cardId: card.id, billingDueDate: card.invoiceBillingDueDate }}
                  >
                    Ver fatura
                  </Link>
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => onReactivate(card.id)}
                className="rounded-full"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reativar
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function CategoryBudgets({
  data,
}: {
  data: {
    periodStart: string;
    budgets: Array<{
      id: string;
      category: string;
      limitAmount: number;
      spent: number;
      scheduled: number;
      projectedRemaining: number;
      remaining: number;
      percentageUsed: number;
      status: "normal" | "attention" | "reached" | "exceeded";
    }>;
    summary: { total: number; attention: number; reached: number; exceeded: number };
  };
}) {
  return (
    <>
      <section className="zen-card mt-2 p-5" aria-label="Resumo dos orçamentos por categoria">
        <div className="flex items-center gap-2">
          <PiggyBank className="h-5 w-5 text-primary" aria-hidden />
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Orçamentos por categoria
            </p>
            <h2 className="text-lg font-semibold capitalize">{monthLabel(data.periodStart)}</h2>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
          <SummaryItem label="Orçamentos" value={data.summary.total} />
          <SummaryItem label="Atenção" value={data.summary.attention} tone="attention" />
          <SummaryItem label="No limite" value={data.summary.reached} tone="attention" />
          <SummaryItem label="Excedidos" value={data.summary.exceeded} tone="exceeded" />
        </div>
      </section>
      {!data.budgets.length ? (
        <div className="zen-card mt-4 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            Você ainda não definiu orçamentos para este mês.
          </p>
          <Button asChild className="mt-4 rounded-full">
            <Link to="/chat">
              Definir com o Zen <ArrowRight className="ml-2 h-4 w-4" />
            </Link>
          </Button>
        </div>
      ) : (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {data.budgets.map((budget) => {
            const visualWidth = Math.min(Math.max(budget.percentageUsed, 0), 100);
            const exceededBy = Math.max(0, -budget.remaining);
            return (
              <article key={budget.id} className="zen-card p-5" data-testid="budget-card">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <CategoryIcon
                      category={budget.category}
                      className="h-5 w-5 shrink-0 text-primary"
                    />
                    <div className="min-w-0">
                      <h2 className="truncate text-lg font-semibold">{budget.category}</h2>
                      <p className="text-sm text-muted-foreground">
                        {formatMoney(budget.spent)} de {formatMoney(budget.limitAmount)}
                      </p>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2.5 py-1 text-xs font-bold",
                      budget.status === "exceeded"
                        ? "bg-destructive/10 text-destructive"
                        : budget.status === "attention" || budget.status === "reached"
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                          : "bg-primary/10 text-primary",
                    )}
                  >
                    {statusLabel(budget.status)}
                  </span>
                </div>
                <div className="mt-4 flex items-center justify-between gap-3 text-sm font-semibold">
                  <span>
                    {budget.percentageUsed.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%
                  </span>
                  {budget.status === "exceeded" ? (
                    <span className="text-right text-destructive">
                      Limite excedido em {formatMoney(exceededBy)}
                    </span>
                  ) : (
                    <span className="text-right text-muted-foreground">
                      {formatMoney(Math.max(0, budget.remaining))} disponíveis hoje
                    </span>
                  )}
                </div>
                <Progress
                  value={visualWidth}
                  className="mt-2 h-3"
                  aria-label={`Uso do orçamento de ${budget.category}`}
                />
                {budget.scheduled > 0 && (
                  <div className="mt-3 rounded-xl bg-muted/60 p-3 text-sm">
                    <p>Despesas agendadas · {formatMoney(budget.scheduled)}</p>
                    <p>Total previsto · {formatMoney(budget.spent + budget.scheduled)}</p>
                    {budget.projectedRemaining < 0 ? (
                      <p className="font-semibold text-destructive">
                        Excesso previsto de {formatMoney(-budget.projectedRemaining)}
                      </p>
                    ) : (
                      <p>Disponível após agendamentos · {formatMoney(budget.projectedRemaining)}</p>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}

function SummaryItem({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "attention" | "exceeded";
}) {
  return (
    <div className="rounded-2xl bg-muted/60 px-2 py-3">
      <p
        className={cn(
          "text-xl font-bold",
          tone === "exceeded" && "text-destructive",
          tone === "attention" && "text-amber-700 dark:text-amber-300",
        )}
      >
        {value}
      </p>
      <p className="mt-0.5 text-[11px] font-semibold text-muted-foreground">{label}</p>
    </div>
  );
}
