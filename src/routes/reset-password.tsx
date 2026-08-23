import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import zenLogo from "@/assets/zen-logo.png";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [ready, setReady] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY" || session) setReady(true);
    });
    supabase.auth.getSession().then(({ data: sessionData }) => {
      if (sessionData.session) setReady(true);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    if (password !== confirm) {
      toast.error("As senhas não são iguais.");
      return;
    }
    setLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setDone(true);
      toast.success("Senha atualizada");
      window.setTimeout(() => navigate({ to: "/dashboard", replace: true }), 1200);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não consegui atualizar a senha agora.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col surface-soft px-6 py-12 md:justify-center">
      <div className="mx-auto w-full max-w-md md:max-w-lg">
        <div className="flex flex-col items-center text-center">
          <img src={zenLogo} alt="Zen" width={80} height={80} className="h-20 w-20" />
          <h1 className="mt-4 text-3xl font-semibold">Criar nova senha</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {done
              ? "Sua senha foi atualizada. Levando você para o BolsoZen."
              : "Defina uma nova senha para sua conta."}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="zen-card mt-8 space-y-4 p-6">
          <label className="block space-y-1.5">
            <span className="text-sm font-semibold">Nova senha</span>
            <Input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="h-12 rounded-2xl px-4 text-base shadow-none"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-semibold">Confirme a nova senha</span>
            <Input
              type="password"
              required
              minLength={6}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              className="h-12 rounded-2xl px-4 text-base shadow-none"
            />
          </label>
          {!ready ? (
            <p className="text-sm text-muted-foreground">
              Abra esta página pelo link que enviei no seu e-mail.
            </p>
          ) : null}
          <Button
            type="submit"
            disabled={loading || !ready || done}
            className="h-13 w-full rounded-full surface-calm py-4 text-base font-bold text-primary-foreground shadow-zen"
          >
            {done ? "Senha atualizada" : loading ? "Um instante..." : "Salvar nova senha"}
          </Button>
        </form>

        <Button
          type="button"
          variant="ghost"
          onClick={() => navigate({ to: "/auth", search: { mode: "signin" } })}
          className="mt-6 h-11 w-full text-center text-sm font-semibold text-primary"
        >
          Voltar para o login
        </Button>
      </div>
    </div>
  );
}
