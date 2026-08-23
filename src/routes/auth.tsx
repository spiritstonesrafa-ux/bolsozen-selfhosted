import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import zenLogo from "@/assets/zen-logo.png";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isPasswordRecoveryCallback } from "@/lib/auth-recovery";

export const Route = createFileRoute("/auth")({
  validateSearch: z.object({ mode: z.enum(["signin", "signup"]).optional() }),
  head: () => ({
    meta: [
      { title: "Entrar no BolsoZen" },
      { name: "description", content: "Acesse sua conta BolsoZen e converse com o Zen." },
      { property: "og:title", content: "Entrar no BolsoZen" },
      { property: "og:description", content: "Acesse sua conta BolsoZen e converse com o Zen." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const navigate = useNavigate();
  const search = Route.useSearch();
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">(search.mode ?? "signup");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  useEffect(() => {
    const goToPasswordRecovery = () => {
      void navigate({ to: "/reset-password", replace: true });
    };

    if (isPasswordRecoveryCallback()) goToPasswordRecovery();

    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") {
        goToPasswordRecovery();
        return;
      }
      if (session) navigate({ to: "/dashboard", replace: true });
    });
    supabase.auth.getSession().then(({ data: s }) => {
      if (s.session && !isPasswordRecoveryCallback()) {
        navigate({ to: "/dashboard", replace: true });
      }
    });
    return () => data.subscription.unsubscribe();
  }, [navigate]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    try {
      if (mode === "forgot") {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        setResetSent(true);
      } else if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: window.location.origin,
            data: { display_name: name || email.split("@")[0] },
          },
        });
        if (error) throw error;
        if (!data.session) setCheckEmail(true);
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não consegui concluir agora.");
    } finally {
      setLoading(false);
    }
  }

  function changeMode(nextMode: "signin" | "signup" | "forgot") {
    setCheckEmail(false);
    setResetSent(false);
    setMode(nextMode);
  }

  return (
    <div className="flex min-h-dvh flex-col surface-soft px-6 py-12 md:justify-center">
      <div className="mx-auto w-full max-w-md md:max-w-lg">
        <div className="flex flex-col items-center text-center">
          <img src={zenLogo} alt="Zen" width={80} height={80} className="h-20 w-20" />
          <h1 className="mt-4 text-3xl font-semibold">
            {mode === "signup"
              ? "Vamos começar"
              : mode === "forgot"
                ? "Recuperar senha"
                : "Bem-vindo de volta"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {mode === "signup"
              ? "Crie sua conta e converse com o Zen em segundos."
              : mode === "forgot"
                ? "Envio um link no seu e-mail para você criar uma nova senha."
                : "Entre para continuar sua jornada tranquila."}
          </p>
        </div>

        {checkEmail ? (
          <div className="zen-card mt-8 p-6 text-center">
            <p className="text-sm font-medium">
              Enviei um e-mail de confirmação para <strong>{email}</strong>. Confirme para entrar.
            </p>
          </div>
        ) : resetSent ? (
          <div className="zen-card mt-8 p-6 text-center">
            <p className="text-sm font-medium">
              Se existir uma conta para este e-mail, enviei as instruções de recuperação. Confira
              sua caixa de entrada.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="zen-card mt-8 space-y-4 p-6">
            {mode === "signup" ? (
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold">Como posso te chamar?</span>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Seu nome"
                  className="h-12 rounded-2xl px-4 text-base shadow-none"
                />
              </label>
            ) : null}
            <label className="block space-y-1.5">
              <span className="text-sm font-semibold">E-mail</span>
              <Input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="voce@email.com"
                className="h-12 rounded-2xl px-4 text-base shadow-none"
              />
            </label>
            {mode !== "forgot" ? (
              <label className="block space-y-1.5">
                <span className="text-sm font-semibold">Senha</span>
                <Input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="mínimo 6 caracteres"
                  className="h-12 rounded-2xl px-4 text-base shadow-none"
                />
              </label>
            ) : null}
            <Button
              type="submit"
              disabled={loading}
              className="h-13 w-full rounded-full surface-calm py-4 text-base font-bold text-primary-foreground shadow-zen transition-transform active:scale-[0.99] motion-reduce:transform-none"
            >
              {loading
                ? "Um instante..."
                : mode === "signup"
                  ? "Criar conta"
                  : mode === "forgot"
                    ? "Enviar link de recuperação"
                    : "Entrar"}
            </Button>
            {mode === "signin" ? (
              <Button
                type="button"
                variant="link"
                onClick={() => changeMode("forgot")}
                className="h-auto w-full p-0 text-sm font-semibold"
              >
                Esqueci minha senha?
              </Button>
            ) : null}
          </form>
        )}

        <Button
          type="button"
          onClick={() => changeMode(mode === "signup" ? "signin" : "signin")}
          variant="ghost"
          className="mt-6 h-11 w-full text-center text-sm font-semibold text-primary"
        >
          {mode === "signup"
            ? "Já tenho uma conta"
            : mode === "forgot"
              ? "Voltar para o login"
              : "Quero criar uma conta"}
        </Button>
      </div>
    </div>
  );
}
