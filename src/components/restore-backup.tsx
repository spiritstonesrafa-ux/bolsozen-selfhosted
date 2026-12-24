import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { restoreBackup } from "@/lib/finance.functions";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
} from "./ui/dialog";

const labels: Record<string, string> = {
  transactions: "Lançamentos",
  goals: "Metas",
  commitments: "Compromissos",
  credit_cards: "Cartões",
  card_budgets: "Limites de cartão",
  category_budgets: "Orçamentos",
  card_settlements: "Pagamentos de fatura",
  profiles: "Perfil",
  cash_balance_settings: "Saldo inicial",
  notification_preferences: "Preferências de lembrete",
};

export function RestoreBackup() {
  const run = useServerFn(restoreBackup);
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{
    raw: string;
    plan: Extract<Awaited<ReturnType<typeof run>>, { ok: true }>["plan"];
  } | null>(null);

  async function submit(file?: File) {
    if (busy || (!file && !preview)) return;
    setBusy(true);
    setError("");
    try {
      const raw = file ? await file.text() : preview!.raw;
      const answer = await run({
        data: { raw, ...(!file ? { revision: preview!.plan.revision } : {}) },
      });
      if (!answer.ok) {
        setPreview(null);
        setError(answer.message);
        return;
      }
      if (!answer.plan.applied) {
        setPreview({ raw, plan: answer.plan });
        return;
      }
      setOpen(false);
      setPreview(null);
      toast.success(
        `Restauração concluída. ${answer.plan.added === 1 ? "1 registro adicionado" : answer.plan.added + " registros adicionados"}.`,
      );
      void cache.invalidateQueries();
    } catch {
      setPreview(null);
      setError(
        "Não foi possível confirmar o resultado. Verifique a conexão e revise o arquivo novamente.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!busy) {
          setPreview(null);
          setError("");
          setOpen(v);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className="flex h-auto min-h-16 w-full items-center justify-start gap-3 rounded-none p-4 text-left hover:bg-muted/40"
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
            <Upload className="h-5 w-5" />
          </span>
          <span>
            <span className="block text-sm font-semibold">Restaurar backup</span>
            <span className="block text-xs text-muted-foreground">
              Revise um arquivo JSON antes de importar
            </span>
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Restaurar backup</DialogTitle>
          <DialogDescription>
            Escolha um backup desta conta. O BolsoZen só adiciona registros ausentes. Mantém os
            dados atuais quando o identificador já existe, inclusive o perfil, o saldo inicial e as
            preferências.
          </DialogDescription>
        </DialogHeader>
        <label className="text-sm font-medium">
          Arquivo JSON
          <input
            type="file"
            accept=".json,application/json"
            className="mt-2 block w-full min-w-0 text-sm"
            disabled={busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) {
                setPreview(null);
                void submit(file);
              }
            }}
          />
        </label>
        {busy && <p role="status">{preview ? "Restaurando…" : "Validando arquivo…"}</p>}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {preview && (
          <div className="space-y-3 text-sm">
            <p role="status" className="font-semibold">
              {preview.plan.added
                ? `${preview.plan.added} ${preview.plan.added === 1 ? "registro" : "registros"} para adicionar`
                : "Nenhum registro novo"}
            </p>
            <dl>
              {Object.entries(preview.plan.counts)
                .filter(([, n]) => n > 0)
                .map(([key, n]) => (
                  <div key={key} className="flex justify-between gap-2 border-b py-1">
                    <dt>{labels[key]}</dt>
                    <dd>{n}</dd>
                  </div>
                ))}
            </dl>
            <p>
              {preview.plan.skipped === 1
                ? "1 registro existente será preservado."
                : preview.plan.skipped + " registros existentes serão preservados."}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
            Cancelar
          </Button>
          <Button disabled={busy || !preview?.plan.added} onClick={() => void submit()}>
            Confirmar restauração
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
