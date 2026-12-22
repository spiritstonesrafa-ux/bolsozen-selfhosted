import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import zenLogo from "@/assets/zen-logo.png";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isPasswordRecoveryCallback } from "@/lib/auth-recovery";

export const Route = createFileRoute("/auth")({
  validateSearch: z.object({
    mode: z.enum(["signin", "signup"]).optional(),
    code: z.string().optional(),
    error: z.string().optional(),
    error_description: z.string().optional(),
  }),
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
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">(search.mode ?? "signup");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  useEffect(() => {
    const oauthError = search.error_description || search.error;
    if (oauthError) {
      toast.error(oauthError || "Não foi possível entrar com o Google.");
    }
  }, [search.error, search.error_description]);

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

  async function handleGoogleSignIn() {
    setGoogleLoading(true);
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth`,
          queryParams: {
            prompt: "select_account",
          },
        },
      });
      if (error) throw error;
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Não consegui iniciar o login com Google.",
      );
      setGoogleLoading(false);
    }
  }

  return (
    <div className="flex min-h-dvh w-full max-w-full flex-col overflow-x-clip surface-soft px-6 py-12 md:justify-center">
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
                <div className="relative">
                  <Input
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="mínimo 6 caracteres"
                    className="h-12 rounded-2xl pl-4 pr-12 text-base shadow-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                    className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden />
                    )}
                  </button>
                </div>
              </label>
            ) : null}
            <Button
              type="submit"
              disabled={!ready || loading || googleLoading}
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
                disabled={!ready}
                onClick={() => changeMode("forgot")}
                className="h-auto w-full p-0 text-sm font-semibold"
              >
                Esqueci minha senha?
              </Button>
            ) : null}
            {mode !== "forgot" ? (
              <>
                <div className="relative flex items-center py-1">
                  <div className="flex-grow border-t border-border/70" />
                  <span className="mx-3 shrink-0 text-xs font-medium uppercase text-muted-foreground">
                    ou
                  </span>
                  <div className="flex-grow border-t border-border/70" />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!ready || loading || googleLoading}
                  onClick={handleGoogleSignIn}
                  className="h-12 w-full gap-2.5 rounded-full border-border bg-background/80 text-sm font-semibold shadow-none hover:bg-accent"
                >
                  <GoogleIcon />
                  {googleLoading ? "Conectando ao Google..." : "Continuar com Google"}
                </Button>
              </>
            ) : null}
          </form>
        )}

        <Button
          type="button"
          disabled={!ready}
          onClick={() => changeMode(mode === "signin" ? "signup" : "signin")}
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

function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3.02h3.88c2.27-2.09 3.54-5.17 3.54-8.89Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3.02c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.27v3.12A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.27A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.27V6.61H1.27A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.39l4.01-3.12Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.78c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.61l4.01 3.12c.95-2.84 3.6-4.95 6.72-4.95Z"
      />
    </svg>
  );
}
