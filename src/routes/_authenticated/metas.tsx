import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addToGoal, createGoal, deleteGoal, listGoals } from "@/lib/finance.functions";
import { formatMoney, parseMoneyInput } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { goalMessage } from "@/lib/zen-copy";
import { PartyPopper, Target } from "lucide-react";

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
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");

  const fetchGoals = useServerFn(listGoals);
  const create = useServerFn(createGoal);
  const contribute = useServerFn(addToGoal);
  const remove = useServerFn(deleteGoal);

  const { data, isLoading } = useQuery({ queryKey: queryKeys.goals, queryFn: () => fetchGoals() });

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

  const [celebrating, setCelebrating] = useState<string | null>(null);

  const contributeMutation = useMutation({
    mutationFn: (vars: { id: string; amount: number; willComplete: boolean; goalId: string }) =>
      contribute({ data: { id: vars.id, amount: vars.amount } }),
    onSuccess: (_result, vars) => {
      if (vars.willComplete) {
        setCelebrating(vars.goalId);
        toast.success("Meta conquistada! 🎉 Que jornada linda.");
        window.setTimeout(() => setCelebrating(null), 2200);
      } else {
        toast.success("Guardado! Você está mais perto.");
      }
      invalidate();
    },
    onError: () => toast.error("Não consegui atualizar agora."),
  });

  const removeMutation = useMutation({
    mutationFn: (id: string) => remove({ data: { id } }),
    onSuccess: () => {
      toast.success("Meta removida");
      invalidate();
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

      <ul className="mt-4 space-y-3">
        {isLoading ? (
          <li className="h-28 animate-pulse rounded-3xl bg-muted" />
        ) : (data ?? []).length === 0 ? (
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
                  <Button
                    type="button"
                    aria-label={`Remover ${goal.title}`}
                    onClick={() => removeMutation.mutate(goal.id)}
                    variant="ghost"
                    size="icon"
                    className="shrink-0 rounded-xl text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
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
                          type="button"
                          onClick={() =>
                            contributeMutation.mutate({
                              id: goal.id,
                              goalId: goal.id,
                              amount,
                              willComplete: saved + amount >= targetAmount,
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
    </AppShell>
  );
}
