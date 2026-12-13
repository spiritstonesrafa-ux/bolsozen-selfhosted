import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { BottomNav } from "@/components/bottom-nav";
import zenLogo from "@/assets/zen-logo.png";
import { cn } from "@/lib/utils";

export function AppShell({
  title,
  subtitle,
  children,
  action,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  action?: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="min-h-dvh w-full max-w-full overflow-x-clip surface-soft pb-28 lg:pb-10 lg:pl-60">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-primary-foreground focus:shadow-lg"
      >
        Pular para o conteúdo
      </a>
      <header
        className={cn(
          "mx-auto grid w-full max-w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 pt-8 pb-4 transition-[max-width] duration-300 sm:px-5 md:max-w-2xl md:px-6 lg:pt-10",
          wide ? "lg:max-w-[1080px]" : "lg:max-w-3xl",
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to="/dashboard"
            aria-label="Ir para o início"
            className="shrink-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <img
              src={zenLogo}
              alt="Zen, o assistente do BolsoZen"
              width={40}
              height={40}
              className="h-10 w-10"
            />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold">{title}</h1>
            {subtitle ? <p className="truncate text-sm text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        {action}
      </header>
      <main
        id="main-content"
        className={cn(
          "mx-auto w-full max-w-full px-4 transition-[max-width] duration-300 sm:px-5 md:max-w-2xl md:px-6",
          wide ? "lg:max-w-[1080px]" : "lg:max-w-3xl",
        )}
      >
        {children}
      </main>
      <BottomNav />
    </div>
  );
}
