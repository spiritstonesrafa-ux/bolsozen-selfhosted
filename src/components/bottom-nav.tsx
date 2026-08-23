import { Link, useRouterState } from "@tanstack/react-router";
import {
  Home,
  MessageCircle,
  ListOrdered,
  Target,
  User,
  CalendarDays,
  PiggyBank,
} from "lucide-react";
import { cn } from "@/lib/utils";

const items = [
  { to: "/dashboard", label: "Início", icon: Home },
  { to: "/agenda", label: "Agenda", icon: CalendarDays },
  { to: "/historico", label: "Histórico", icon: ListOrdered },
  { to: "/chat", label: "Zen", icon: MessageCircle, highlight: true },
  { to: "/metas", label: "Metas", icon: Target },
  { to: "/orcamentos", label: "Orçamentos", icon: PiggyBank },
  { to: "/perfil", label: "Perfil", icon: User },
] as const;

export function BottomNav() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur shadow-float">
      <ul className="mx-auto grid max-w-md grid-cols-7 items-end px-1 py-2 md:max-w-2xl md:px-6">
        {items.map((item) => {
          const active = pathname.startsWith(item.to);
          const Icon = item.icon;
          if ("highlight" in item && item.highlight) {
            return (
              <li key={item.to} className="flex justify-center">
                <Link
                  to={item.to}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className="-mt-7 flex h-16 w-16 flex-col items-center justify-center gap-0.5 rounded-full surface-calm text-primary-foreground shadow-zen transition-transform hover:scale-[1.03] active:scale-95 motion-reduce:transform-none"
                >
                  <Icon className="h-6 w-6" />
                  <span className="text-[10px] font-bold">{item.label}</span>
                </Link>
              </li>
            );
          }
          return (
            <li key={item.to}>
              <Link
                to={item.to}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-2 text-[11px] font-semibold transition-colors hover:bg-secondary/60",
                  active ? "text-primary" : "text-muted-foreground",
                )}
              >
                <Icon className={cn("h-5 w-5", active && "scale-110 transition-transform")} />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
