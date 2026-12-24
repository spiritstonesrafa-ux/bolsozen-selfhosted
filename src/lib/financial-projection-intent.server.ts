import type { AuthedClient } from "@/lib/finance.server";
import {
  getFinancialProjection,
  type KnownProjectionWindow,
} from "@/lib/financial-projection-engine.server";

export type ProjectionIntent =
  | "query_projection_next_7_days"
  | "query_projection_next_30_days"
  | "query_projection_remaining_month"
  | "query_projection_next_month"
  | "query_projection_month_end_known"
  | "query_projection_unsupported";

export type ProjectionIntentResult = {
  handled: true;
  intent: ProjectionIntent;
  action: "query";
  response: string;
  data: { total: number; count: number };
  skipLLM: true;
};

const MAX_DETAIL_ITEMS = 5;
const MONEY = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function money(value: number): string {
  return MONEY.format(value);
}

function dateLabel(value: string): string {
  const [, month, day] = value.split("-");
  return `${day}/${month}`;
}

function detailLines(window: KnownProjectionWindow): string {
  const lines = window.items
    .slice(0, MAX_DETAIL_ITEMS)
    .map(
      (item) =>
        `\u2022 ${item.description} \u2014 ${money(item.amount)} \u2014 ${dateLabel(item.date)}`,
    );
  const remaining = window.items.length - lines.length;
  if (remaining > 0) lines.push(`e mais ${remaining} compromissos conhecidos.`);
  return lines.length ? `\n${lines.join("\n")}` : "";
}

function result(
  intent: ProjectionIntent,
  response: string,
  window: KnownProjectionWindow,
): ProjectionIntentResult {
  return {
    handled: true,
    intent,
    action: "query",
    response,
    data: { total: window.total, count: window.count },
    skipLLM: true,
  };
}

function windowResponse(
  intent: ProjectionIntent,
  window: KnownProjectionWindow,
  label: string,
): ProjectionIntentResult {
  if (!window.count) {
    return result(
      intent,
      `N\u00e3o encontrei compromissos conhecidos ${label}.\n\nIsso considera apenas os compromissos cadastrados.`,
      window,
    );
  }
  return result(
    intent,
    `Voc\u00ea tem ${money(window.total)} em ${window.count} compromisso${window.count === 1 ? "" : "s"} conhecido${window.count === 1 ? "" : "s"} ${label}.${detailLines(window)}\n\nIsso considera apenas os compromissos cadastrados.`,
    window,
  );
}

export function classifyProjectionIntent(text: string): ProjectionIntent | null {
  if (/(quanto|qual).*(vou gastar|vai gastar|vai sobrar|sobrar na minha conta)/i.test(text)) {
    return "query_projection_unsupported";
  }
  if (/(como fica|resultado).*(depois|ap\u00f3s|apos).*(contas|compromissos|pagar)/i.test(text)) {
    return "query_projection_month_end_known";
  }
  if (
    /(m\u00eas que vem|mes que vem|pr\u00f3ximo m\u00eas|proximo mes)/i.test(text) &&
    /(compromiss|compromet|pagar|contas|venc)/i.test(text)
  ) {
    return "query_projection_next_month";
  }
  if (
    /(at\u00e9 o fim do m\u00eas|ate o fim do mes|ainda.*(pagar|compromet|contas.*m\u00eas|contas.*mes))/i.test(
      text,
    )
  ) {
    return "query_projection_remaining_month";
  }
  if (
    /(pr\u00f3ximos?\s+30\s+dias|proximos?\s+30\s+dias)/i.test(text) &&
    /(compromiss|compromet|pagar|contas|venc)/i.test(text)
  ) {
    return "query_projection_next_30_days";
  }
  if (
    /(pr\u00f3ximos?\s+7\s+dias|proximos?\s+7\s+dias)/i.test(text) &&
    /(compromiss|compromet|pagar|contas|venc)/i.test(text)
  ) {
    return "query_projection_next_7_days";
  }
  return null;
}

export async function routeProjectionIntent({
  text,
  supabase,
  userId,
}: {
  text: string;
  supabase: AuthedClient;
  userId: string;
}): Promise<ProjectionIntentResult | null> {
  const intent = classifyProjectionIntent(text);
  if (!intent) return null;
  if (intent === "query_projection_unsupported") {
    return result(
      intent,
      "Eu n\u00e3o consigo prever todos os seus gastos futuros, mas posso mostrar os compromissos conhecidos cadastrados.",
      { startDate: "", endDate: "", total: 0, count: 0, items: [] },
    );
  }
  try {
    const projection = await getFinancialProjection(supabase, userId);
    const windows: Record<
      Exclude<
        ProjectionIntent,
        "query_projection_unsupported" | "query_projection_month_end_known"
      >,
      KnownProjectionWindow
    > = {
      query_projection_next_7_days: projection.next7Days,
      query_projection_next_30_days: projection.next30Days,
      query_projection_remaining_month: projection.remainingCurrentMonth,
      query_projection_next_month: projection.nextMonth,
    };
    if (intent !== "query_projection_month_end_known") {
      const window = windows[intent];
      const labels: Record<keyof typeof windows, string> = {
        query_projection_next_7_days: "nos pr\u00f3ximos 7 dias",
        query_projection_next_30_days: "nos pr\u00f3ximos 30 dias",
        query_projection_remaining_month: "at\u00e9 o fim do m\u00eas",
        query_projection_next_month: "para o pr\u00f3ximo m\u00eas",
      };
      return windowResponse(intent, window, labels[intent]);
    }
    return result(
      intent,
      `Seu resultado atual do m\u00eas \u00e9 ${money(projection.monthEndKnownProjection.currentMonthResult)}.\nO saldo dos lançamentos futuros cadastrados é ${money(projection.monthEndKnownProjection.scheduledBalance)}.\nVoc\u00ea ainda tem ${money(projection.monthEndKnownProjection.knownRemainingExpenses)} em compromissos conhecidos.\nDepois desses compromissos, o resultado fica em ${money(projection.monthEndKnownProjection.resultAfterKnownCommitments)}.\n\nIsso considera os lançamentos e compromissos cadastrados e n\u00e3o inclui gastos espont\u00e2neos futuros nem receitas futuras n\u00e3o cadastradas.`,
      projection.remainingCurrentMonth,
    );
  } catch (error) {
    console.error(
      "[FIN_ROUTER_QUERY] projection_intent_error type=" +
        (error instanceof Error ? error.name : "unknown"),
    );
    return result(intent, "N\u00e3o consegui calcular seus compromissos agora. Tente novamente.", {
      startDate: "",
      endDate: "",
      total: 0,
      count: 0,
      items: [],
    });
  }
}
