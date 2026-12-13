import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import zenLogo from "@/assets/zen-logo.png";
import { MessageCircle, Sprout, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isPasswordRecoveryCallback } from "@/lib/auth-recovery";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "BolsoZen — controle financeiro por conversa" },
      {
        name: "description",
        content:
          "Registre gastos e receitas conversando com o Zen. Menos de um minuto por dia para organizar sua vida financeira.",
      },
      { property: "og:title", content: "BolsoZen — controle financeiro por conversa" },
      {
        property: "og:description",
        content:
          "Registre gastos e receitas conversando com o Zen. Menos de um minuto por dia para organizar sua vida financeira.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Landing,
});

function Landing() {
  const navigate = useNavigate();

  useEffect(() => {
    if (isPasswordRecoveryCallback()) {
      void navigate({ to: "/reset-password", replace: true });
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      if (data.session && !isPasswordRecoveryCallback()) {
        navigate({ to: "/dashboard", replace: true });
      }
    });
  }, [navigate]);

  return (
    <div className="flex min-h-dvh w-full max-w-full flex-col overflow-x-clip surface-soft">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-6 pt-16 pb-10 md:max-w-xl md:pt-20 lg:max-w-2xl">
        <div className="flex flex-col items-center text-center">
          <img
            src={zenLogo}
            alt="Zen, mascote do BolsoZen"
            width={128}
            height={128}
            className="h-32 w-32"
          />
          <h1 className="mt-6 text-4xl font-semibold leading-tight">BolsoZen</h1>
          <p className="mt-3 text-base text-muted-foreground">
            Seu dinheiro organizado com calma. Você conversa, o Zen registra.
          </p>
        </div>

        <ul className="mt-10 space-y-3 md:grid md:grid-cols-3 md:gap-3 md:space-y-0">
          {[
            { icon: MessageCircle, text: "“Gastei R$42 no mercado.” Pronto, registrado." },
            { icon: Wallet, text: "Saldo, receitas e despesas sempre claros." },
            { icon: Sprout, text: "Metas com incentivo do Zen, sem cobrança." },
          ].map((item) => (
            <li
              key={item.text}
              className="zen-card flex items-center gap-4 p-4 md:flex-col md:items-start md:p-5"
            >
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-secondary text-primary">
                <item.icon className="h-5 w-5" />
              </span>
              <p className="min-w-0 text-sm font-medium">{item.text}</p>
            </li>
          ))}
        </ul>

        <div className="mx-auto mt-auto w-full max-w-md space-y-3 pt-10">
          <Button
            asChild
            className="h-14 w-full rounded-full surface-calm text-base font-bold shadow-zen transition-transform active:scale-[0.98] motion-reduce:transform-none"
          >
            <Link to="/auth">Começar agora</Link>
          </Button>
          <Button
            asChild
            variant="outline"
            className="h-12 w-full rounded-full bg-card text-sm font-semibold shadow-none"
          >
            <Link to="/auth" search={{ mode: "signin" }}>
              Já tenho conta
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
