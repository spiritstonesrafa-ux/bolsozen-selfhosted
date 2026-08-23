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
    <div className="min-h-dvh surface-soft pb-28">
      <header
        className={cn(
          "mx-auto grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 pt-8 pb-4 transition-[max-width] duration-300 md:max-w-2xl md:px-6 lg:pt-10",
          wide ? "lg:max-w-[1080px]" : "lg:max-w-3xl",
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <img
            src={zenLogo}
            alt="Zen, o assistente do BolsoZen"
            width={40}
            height={40}
            className="h-10 w-10 shrink-0"
          />
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold">{title}</h1>
            {subtitle ? <p className="truncate text-sm text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        {action}
      </header>
      <main
        className={cn(
          "mx-auto w-full px-5 transition-[max-width] duration-300 md:max-w-2xl md:px-6",
          wide ? "lg:max-w-[1080px]" : "lg:max-w-3xl",
        )}
      >
        {children}
      </main>
      <BottomNav />
    </div>
  );
}
