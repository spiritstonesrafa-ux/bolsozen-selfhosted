import { Link, useRouterState } from "@tanstack/react-router";
import {
  CalendarDays,
  CreditCard,
  Home,
  ListOrdered,
  MessageCircle,
  MoreHorizontal,
  PiggyBank,
  Target,
  User,
} from "lucide-react";
import zenLogo from "@/assets/zen-logo.png";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const desktopItems = [
  { to: "/dashboard", label: "Início", icon: Home },
  { to: "/agenda", label: "Agenda", icon: CalendarDays },
  { to: "/historico", label: "Histórico", icon: ListOrdered },
  { to: "/metas", label: "Metas", icon: Target },
  { to: "/orcamentos", label: "Orçamentos", icon: PiggyBank },
  { to: "/perfil", label: "Perfil", icon: User },
] as const;

export function BottomNav() {
  const location = useRouterState({
    select: (s) => ({
      pathname: s.location.pathname,
      searchStr: s.location.searchStr,
    }),
  });
  const pathname = location.pathname;
  const isCardsTab = pathname === "/orcamentos" && location.searchStr.includes("tab=cards");
  const isMoreActive =
    pathname.startsWith("/agenda") ||
    pathname.startsWith("/metas") ||
    pathname.startsWith("/perfil") ||
    isCardsTab;

  return (
    <>
      <aside
        aria-label="Navegação principal"
        className="fixed inset-y-0 left-0 z-40 hidden w-60 flex-col border-r border-border bg-card/95 px-4 py-6 backdrop-blur lg:flex"
      >
        <Link
          to="/dashboard"
          className="flex items-center gap-3 rounded-2xl px-2 py-1.5 transition-colors hover:bg-secondary/60"
        >
          <img src={zenLogo} alt="BolsoZen" width={36} height={36} className="h-9 w-9 shrink-0" />
          <span className="font-display text-xl font-semibold tracking-tight">BolsoZen</span>
        </Link>

        <Link
          to="/chat"
          aria-current={pathname.startsWith("/chat") ? "page" : undefined}
          className="mt-6 flex h-11 items-center justify-center gap-2 rounded-full surface-calm px-4 text-sm font-bold text-primary-foreground shadow-zen transition-transform hover:scale-[1.02] active:scale-[0.98] motion-reduce:transform-none"
        >
          <MessageCircle className="h-4 w-4" aria-hidden />
          <span>Falar com o Zen</span>
        </Link>

        <nav aria-label="Menu lateral" className="mt-6 flex-1 space-y-1">
          {desktopItems.map((item) => {
            const active =
              item.to === "/orcamentos"
                ? pathname.startsWith("/orcamentos") && !isCardsTab
                : pathname.startsWith(item.to);
            const Icon = item.icon;
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-11 items-center gap-3 rounded-2xl px-3 text-sm font-semibold transition-colors",
                  active
                    ? "bg-secondary text-primary"
                    : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden />
                <span>{item.label}</span>
              </Link>
            );
          })}
          <Link
            to="/orcamentos"
            search={{ tab: "cards" }}
            aria-current={isCardsTab ? "page" : undefined}
            className={cn(
              "flex h-11 items-center gap-3 rounded-2xl px-3 text-sm font-semibold transition-colors",
              isCardsTab
                ? "bg-secondary text-primary"
                : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
            )}
          >
            <CreditCard className="h-4 w-4 shrink-0" aria-hidden />
            <span>Cartões</span>
          </Link>
        </nav>
      </aside>

      <nav
        aria-label="Navegação principal"
        className="fixed inset-x-0 bottom-0 z-40 w-full max-w-full overflow-x-clip border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] shadow-float backdrop-blur lg:hidden"
      >
        <ul className="mx-auto grid w-full max-w-md grid-cols-5 items-end px-1 py-2 md:max-w-2xl md:px-6">
          <li className="min-w-0">
            <Link
              to="/dashboard"
              aria-current={pathname.startsWith("/dashboard") ? "page" : undefined}
              className={cn(
                "flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 text-[10px] font-semibold transition-colors hover:bg-secondary/60 sm:px-2 sm:text-[11px]",
                pathname.startsWith("/dashboard") ? "text-primary" : "text-muted-foreground",
              )}
            >
              <Home
                className={cn(
                  "h-5 w-5 shrink-0",
                  pathname.startsWith("/dashboard") && "scale-110 transition-transform",
                )}
                aria-hidden
              />
              <span className="max-w-full truncate">Início</span>
            </Link>
          </li>

          <li className="min-w-0">
            <Link
              to="/historico"
              aria-current={pathname.startsWith("/historico") ? "page" : undefined}
              className={cn(
                "flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 text-[10px] font-semibold transition-colors hover:bg-secondary/60 sm:px-2 sm:text-[11px]",
                pathname.startsWith("/historico") ? "text-primary" : "text-muted-foreground",
              )}
            >
              <ListOrdered
                className={cn(
                  "h-5 w-5 shrink-0",
                  pathname.startsWith("/historico") && "scale-110 transition-transform",
                )}
                aria-hidden
              />
              <span className="max-w-full truncate">Histórico</span>
            </Link>
          </li>

          <li className="flex min-w-0 justify-center">
            <Link
              to="/chat"
              aria-label="Zen"
              aria-current={pathname.startsWith("/chat") ? "page" : undefined}
              className="-mt-6 flex h-14 w-14 flex-col items-center justify-center gap-0.5 rounded-full surface-calm text-primary-foreground shadow-zen transition-transform hover:scale-[1.03] active:scale-95 motion-reduce:transform-none sm:-mt-7 sm:h-16 sm:w-16"
            >
              <MessageCircle className="h-5 w-5 sm:h-6 sm:w-6" aria-hidden />
              <span className="text-[10px] font-bold">Zen</span>
            </Link>
          </li>

          <li className="min-w-0">
            <Link
              to="/orcamentos"
              aria-current={pathname.startsWith("/orcamentos") && !isCardsTab ? "page" : undefined}
              className={cn(
                "flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 text-[10px] font-semibold transition-colors hover:bg-secondary/60 sm:px-2 sm:text-[11px]",
                pathname.startsWith("/orcamentos") && !isCardsTab
                  ? "text-primary"
                  : "text-muted-foreground",
              )}
            >
              <PiggyBank
                className={cn(
                  "h-5 w-5 shrink-0",
                  pathname.startsWith("/orcamentos") &&
                    !isCardsTab &&
                    "scale-110 transition-transform",
                )}
                aria-hidden
              />
              <span className="max-w-full truncate">Orçamentos</span>
            </Link>
          </li>

          <li className="min-w-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Mais opções de navegação"
                  className={cn(
                    "flex min-h-11 w-full min-w-0 flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 text-[10px] font-semibold transition-colors hover:bg-secondary/60 sm:px-2 sm:text-[11px]",
                    isMoreActive ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  <MoreHorizontal
                    className={cn(
                      "h-5 w-5 shrink-0",
                      isMoreActive && "scale-110 transition-transform",
                    )}
                    aria-hidden
                  />
                  <span className="max-w-full truncate">Mais</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="end"
                sideOffset={10}
                className="w-48 rounded-2xl p-1.5"
              >
                <DropdownMenuItem asChild className="h-10 rounded-xl">
                  <Link to="/agenda">
                    <CalendarDays className="h-4 w-4" aria-hidden />
                    <span>Agenda</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild className="h-10 rounded-xl">
                  <Link to="/metas">
                    <Target className="h-4 w-4" aria-hidden />
                    <span>Metas</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild className="h-10 rounded-xl">
                  <Link to="/orcamentos" search={{ tab: "cards" }}>
                    <CreditCard className="h-4 w-4" aria-hidden />
                    <span>Cartões</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild className="h-10 rounded-xl">
                  <Link to="/perfil">
                    <User className="h-4 w-4" aria-hidden />
                    <span>Perfil</span>
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        </ul>
      </nav>
    </>
  );
}
