import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { PartyPopper, Pencil, Plus, Target, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useNotificationSound } from "@/hooks/use-notification-sound";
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
import { addToGoal, createGoal, deleteGoal, listGoals, updateGoal } from "@/lib/finance.functions";
import { formatMoney, parseMoneyInput } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { goalMessage } from "@/lib/zen-copy";

export const Route = createFileRoute("/_authenticated/metas")({
  head: () => ({
    meta: [
      { title: "Suas metas de economia — BolsoZen" },
      { name: "description", content: "Acompanhe metas financeiras e o quanto você já guardou." },
      { property: "og:title", content: "Suas metas de economia — BolsoZen" },
      { property: "og:description", content: "Metas simples, progresso visível, zero cobrança." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Goals,
});

function Goals() {
  const { notify } = useNotificationSound();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");
  const [editingGoal, setEditingGoal] = useState<{
    id: string;
    title: string;
    targetAmount: number;
  } | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editTarget, setEditTarget] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);

  const fetchGoals = useServerFn(listGoals);
  const create = useServerFn(createGoal);
  const edit = useServerFn(updateGoal);
  const contribute = useServerFn(addToGoal);
  const remove = useServerFn(deleteGoal);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: queryKeys.goals,
    queryFn: () => fetchGoals(),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: queryKeys.goals });
    queryClient.invalidateQueries({ queryKey: queryKeys.dashboardAnalytics });
  };

  const createMutation = useMutation({
    mutationFn: () =>
      create({ data: { title: title.trim(), target_amount: parseMoneyInput(target) } }),
    onSuccess: () => {
      setOpen(false);
      setTitle("");
      setTarget("");
      toast.success("Meta criada. Um passo de cada vez.");
      invalidate();
    },
    onError: () => toast.error("Confira o nome e o valor da meta."),
  });

  const editMutation = useMutation({
    mutationFn: () => {
      if (!editingGoal) throw new Error("Meta não selecionada.");
      return edit({
        data: {
          id: editingGoal.id,
          title: editTitle.trim(),
          target_amount: parseMoneyInput(editTarget),
        },
      });
    },
    onSuccess: () => {
      setEditingGoal(null);
      toast.success("Meta atualizada.");
      invalidate();
    },
    onError: () => toast.error("Confira o nome e o valor da meta."),
  });

  const [celebrating, setCelebrating] = useState<string | null>(null);
  const celebrateTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (celebrateTimerRef.current !== null) window.clearTimeout(celebrateTimerRef.current);
    },
    [],
  );

  type Contribution = { id: string; amount: number; operationId: string };
  const { user } = Route.useRouteContext();
  const storageKey = "bolsozen:pending-contribution:" + user.id;
  const [uncertain, setPending] = useState<Contribution | null>(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as Contribution | null;
      return value &&
        typeof value.id === "string" &&
        typeof value.operationId === "string" &&
        [50, 100].includes(value.amount)
        ? value
        : null;
    } catch {
      return null;
    }
  });
  function setUncertain(value: Contribution | null) {
    setPending(value);
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {
      /* Browsers may restrict storage. Keep the in-memory key for this visit. */
    }
  }
  const contributeMutation = useMutation({
    mutationFn: (vars: { id: string; amount: number; operationId: string }) =>
      contribute({ data: { id: vars.id, amount: vars.amount, operationId: vars.operationId } }),
    onMutate: (vars) => {
      setUncertain(vars);
    },
    onSuccess: (result) => {
      setUncertain(null);
      notify();
      if (result.completed) {
        setCelebrating(result.id);
        toast.success("Meta conquistada! 🎉 Que jornada linda.");
        if (celebrateTimerRef.current !== null) window.clearTimeout(celebrateTimerRef.current);
        celebrateTimerRef.current = window.setTimeout(() => setCelebrating(null), 2200);
      } else {
        toast.success("Guardado! Você está mais perto.");
      }
      invalidate();
    },
    onError: (_error, vars) => {
      setUncertain(vars);
      invalidate();
      toast.error("Não consegui confirmar o aporte. Confira o saldo e tente confirmar novamente.");
    },
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => remove({ data: { id } }),
    onSuccess: () => {
      setPendingDelete(null);
      toast.success("Meta removida");
      invalidate();
    },
    onError: () => {
      setPendingDelete(null);
      toast.error("Não consegui remover a meta agora.");
    },
  });

  return (
    <AppShell
      title="Metas"
      subtitle="Pequenos passos, grandes conquistas"
      action={
        <Button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-label="Nova meta"
          aria-expanded={open}
          size="icon"
          className="h-11 w-11 shrink-0 rounded-2xl surface-calm text-primary-foreground shadow-zen transition-transform hover:scale-[1.03] active:scale-95 motion-reduce:transform-none"
        >
          <Plus className="h-5 w-5" />
        </Button>
      }
    >
      {open ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            createMutation.mutate();
          }}
          className="zen-card space-y-3 p-5"
        >
          <label className="block space-y-1.5">
            <span className="text-sm font-semibold">O que você quer conquistar?</span>
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Ex: Viagem para a praia"
              required
              className="h-12 rounded-2xl px-4 shadow-none"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-semibold">Valor da meta (R$)</span>
            <Input
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              inputMode="decimal"
              placeholder="1000"
              required
              className="h-12 rounded-2xl px-4 shadow-none"
            />
          </label>
          <Button
            type="submit"
            disabled={createMutation.isPending}
            className="h-12 w-full rounded-full surface-calm text-sm font-bold text-primary-foreground shadow-zen transition-transform active:scale-[0.99] motion-reduce:transform-none"
          >
            Criar meta
          </Button>
        </form>
      ) : null}

      {isError && (
        <div role="alert" className="zen-card mt-4 p-4">
          Não consegui atualizar suas metas.{" "}
          <Button onClick={() => void refetch()}>Tentar novamente</Button>
        </div>
      )}
      {uncertain && !contributeMutation.isPending && (
        <div role="alert" className="zen-card mt-4 space-y-2 p-4">
          <p>
            O aporte de {formatMoney(uncertain.amount)} em{" "}
            {data?.find((g) => g.id === uncertain.id)?.title ?? "sua meta"} está sem confirmação.
            Repetir a operação com o mesmo código evita um segundo aporte.
          </p>
          <Button
            disabled={contributeMutation.isPending}
            onClick={() => contributeMutation.mutate(uncertain)}
          >
            Confirmar o mesmo aporte
          </Button>
          <Button
            variant="outline"
            disabled={contributeMutation.isPending}
            onClick={() => setUncertain(null)}
          >
            Já conferi o saldo
          </Button>
        </div>
      )}
      <ul className="mt-4 space-y-3">
        {isLoading ? (
          [0, 1].map((item) => (
            <li key={item} className="h-36 animate-pulse rounded-3xl bg-muted" />
          ))
        ) : isError && !data?.length ? null : (data ?? []).length === 0 ? (
          <li className="zen-card p-6 text-center text-sm text-muted-foreground">
            Nenhuma meta ainda. Você também pode pedir ao Zen: “quero juntar R$500 para um curso”.
          </li>
        ) : (
          (data ?? []).map((goal) => {
            const saved = Number(goal.saved_amount);
            const targetAmount = Number(goal.target_amount);
            const progress = Math.min(100, (saved / targetAmount) * 100);
            const remaining = Math.max(0, targetAmount - saved);
            return (
              <li
                key={goal.id}
                className={`zen-card relative overflow-hidden p-5 ${
                  celebrating === goal.id ? "animate-scale-in ring-2 ring-primary" : ""
                }`}
              >
                {celebrating === goal.id ? (
                  <span className="pointer-events-none absolute right-4 top-4 animate-fade-in text-2xl">
                    <span className="sr-only">Meta conquistada</span>
                    <span aria-hidden="true">🎉</span>
                  </span>
                ) : null}
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-base font-semibold">{goal.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatMoney(saved)} de {formatMoney(targetAmount)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      aria-label={`Editar ${goal.title}`}
                      onClick={() => {
                        setEditingGoal({
                          id: goal.id,
                          title: goal.title,
                          targetAmount,
                        });
                        setEditTitle(goal.title);
                        setEditTarget(String(targetAmount).replace(".", ","));
                      }}
                      variant="ghost"
                      size="icon"
                      className="rounded-xl text-muted-foreground hover:text-foreground"
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      aria-label={`Remover ${goal.title}`}
                      onClick={() => setPendingDelete({ id: goal.id, title: goal.title })}
                      disabled={removeMutation.isPending}
                      variant="ghost"
                      size="icon"
                      className="rounded-xl text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <div className="mt-4 flex items-baseline justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                    {goal.completed ? (
                      <PartyPopper className="h-3.5 w-3.5 text-primary" />
                    ) : (
                      <Target className="h-3.5 w-3.5 text-primary" />
                    )}
                    {goal.completed ? "Conquistada" : "Progresso"}
                  </span>
                  <span className="text-2xl font-bold tabular-nums text-primary">
                    {progress.toFixed(0)}%
                  </span>
                </div>
                <div
                  className="mt-2 h-4 overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-label={`Progresso de ${goal.title}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(progress)}
                >
                  <div
                    className="h-full rounded-full surface-calm transition-all duration-700 ease-out"
                    style={{ width: `${Math.max(progress, 4)}%` }}
                  />
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-muted-foreground">Arrecadado</p>
                    <p className="mt-0.5 font-semibold tabular-nums">{formatMoney(saved)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-muted-foreground">Falta</p>
                    <p className="mt-0.5 font-semibold tabular-nums">{formatMoney(remaining)}</p>
                  </div>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                  {goalMessage(progress, Boolean(goal.completed))}
                </p>
                <div className="mt-3 flex items-center justify-end">
                  {!goal.completed ? (
                    <div className="flex gap-2">
                      {[50, 100].map((amount) => (
                        <Button
                          key={amount}
                          disabled={contributeMutation.isPending || !!uncertain || isError}
                          type="button"
                          onClick={() =>
                            contributeMutation.mutate({
                              id: goal.id,
                              operationId: crypto.randomUUID(),
                              amount,
                            })
                          }
                          variant="outline"
                          className="h-11 rounded-full px-3 text-xs font-semibold shadow-none transition-transform active:scale-95 motion-reduce:transform-none"
                        >
                          +{formatMoney(amount)}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })
        )}
      </ul>

      <Dialog
        open={editingGoal !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !editMutation.isPending) setEditingGoal(null);
        }}
      >
        <DialogContent className="rounded-3xl">
          <DialogHeader>
            <DialogTitle>Editar meta</DialogTitle>
            <DialogDescription>
              Atualize o nome ou o valor que você deseja alcançar.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              editMutation.mutate();
            }}
            className="space-y-3"
          >
            <label className="block space-y-1.5">
              <span className="text-sm font-semibold">Nome da meta</span>
              <Input
                value={editTitle}
                onChange={(event) => setEditTitle(event.target.value)}
                required
                className="h-11 rounded-2xl"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-semibold">Valor da meta (R$)</span>
              <Input
                value={editTarget}
                onChange={(event) => setEditTarget(event.target.value)}
                inputMode="decimal"
                required
                className="h-11 rounded-2xl"
              />
            </label>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditingGoal(null)}
                disabled={editMutation.isPending}
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={editMutation.isPending}>
                {editMutation.isPending ? "Salvando..." : "Salvar"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !removeMutation.isPending) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover meta?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete
                ? `Tem certeza que deseja remover a meta "${pendingDelete.title}"? Essa ação não pode ser desfeita.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeMutation.isPending}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={!pendingDelete || removeMutation.isPending}
              onClick={() => {
                if (pendingDelete) removeMutation.mutate(pendingDelete.id);
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {removeMutation.isPending ? "Removendo..." : "Remover"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
