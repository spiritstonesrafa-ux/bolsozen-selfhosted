import { restoreFinancialBackup } from "./backup.server";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getLocalDateString, shiftCivilDate } from "@/lib/local-date";
import { z } from "zod";
import { latestChatMessages } from "@/lib/chat-history";
import { createTransaction } from "./transaction-create.server";
import { applyTransactionPatch } from "./transaction-edit.server";
import {
  financialCategorySchema,
  normalizeFinancialDate,
  positiveAmountSchema,
} from "./financial-validation";
import { ChatRateLimiter } from "./chat-hardening.server";

const backupRateLimiter = new ChatRateLimiter(5, 60_000);

import type { Database } from "@/integrations/supabase/types";
import { readAllById } from "./read-pages.server";
import { adjustGoalBalance } from "./financial-goal-engine.server";
type HistoryItem =
  | (Database["public"]["Tables"]["transactions"]["Row"] & { historyType: "transaction" })
  | {
      historyType: "card_settlement";
      id: string;
      kind: "settlement";
      amount: number;
      description: string;
      category: string;
      card_id: string;
      card_name: string;
      paid_at: string;
      payment_date: string;
      billing_due_date: string;
    };
async function revision(db: import("./finance.server").AuthedClient) {
  const { data, error } = await db.rpc("finance_revision");
  if (error || typeof data !== "string")
    throw new Error("Não consegui verificar a versão dos dados.");
  return data;
}
type HistoryPage = { revision: string; total: number; count: number; items: HistoryItem[] };
function monthEndISO(yearMonth: string): { start: string; end: string } {
  const [yearStr, monthStr] = yearMonth.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${yearMonth}-01`,
    end: `${yearMonth}-${String(lastDay).padStart(2, "0")}`,
  };
}

export const listFinancialHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        range: z.enum(["today", "week", "month"]).default("month"),
        search: z.string().default(""),
        offset: z.number().int().min(0).max(2147483647).default(0),
        kind: z.enum(["all", "income", "expense"]).default("all"),
        category: z.string().default(""),
        month: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
          .optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const today = getLocalDateString();
    const monthBounds = data.month ? monthEndISO(data.month) : null;
    const startISO = monthBounds
      ? monthBounds.start
      : data.range === "week"
        ? shiftCivilDate(today, -6)
        : data.range === "month"
          ? shiftCivilDate(today, -29)
          : today;

    const before = await revision(context.supabase);
    const { data: page, error } = await context.supabase.rpc("financial_history_page", {
      p_start: startISO,
      p_end: shiftCivilDate(monthBounds?.end ?? today, 1),
      p_kind: data.kind,
      p_search: data.search.trim(),
      p_category: data.category.trim(),
      p_offset: data.offset,
    });
    if (error || !page) throw new Error(error?.message ?? "Histórico indisponível.");
    if (before !== (await revision(context.supabase)))
      throw new Error("Histórico atualizado. Consulte novamente.");
    return { ...(page as HistoryPage), revision: before };
  });

const manualAmountSchema = positiveAmountSchema.refine(
  (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
  { message: "Informe no máximo duas casas decimais." },
);

export const createManualTransaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        kind: z.enum(["income", "expense"]),
        description: z.string().trim().min(1).max(120),
        amount: manualAmountSchema,
        category: financialCategorySchema,
        occurred_at: z.string().refine((v) => normalizeFinancialDate(v) === v, "Data inválida."),
        payment_method: z.enum(["pix", "cash", "debit_card"]).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const result = await createTransaction(context.supabase, context.userId, {
      kind: data.kind,
      amount: data.amount,
      description: data.description,
      category: data.category,
      occurredAt: data.occurred_at,
      paymentMethod: data.kind === "expense" ? (data.payment_method ?? null) : null,
    });
    if (!result.ok) throw new Error(result.error);
    return { ok: true };
  });

export const updateManualTransaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        kind: z.enum(["income", "expense"]),
        description: z.string().trim().min(1).max(120),
        amount: manualAmountSchema,
        category: financialCategorySchema,
        occurred_at: z.string().refine((v) => normalizeFinancialDate(v) === v, "Data inválida."),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { id, ...patch } = data;
    const result = await applyTransactionPatch(context.supabase, context.userId, id, patch);
    if (!result.ok) throw new Error(result.erro);
    return { ok: true };
  });

export const deleteTransaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("transactions").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const listGoals = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const goals = await readAllById((after) => {
      const q = context.supabase
        .from("goals")
        .select("*", { count: "exact" })
        .order("id")
        .limit(1000);
      return after ? q.gt("id", after) : q;
    });
    return goals.sort(
      (a, b) =>
        Number(a.completed) - Number(b.completed) || b.created_at.localeCompare(a.created_at),
    );
  });

export const createGoal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({ title: z.string().min(1).max(80), target_amount: z.number().positive() })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("goals")
      .insert({ ...data, user_id: context.userId });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const addToGoal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        amount: z
          .number()
          .finite()
          .refine((n) => n !== 0),
        operationId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const result = await adjustGoalBalance(
      context.supabase,
      context.userId,
      data.id,
      data.amount,
      "form:" + data.operationId,
    );
    if (result.status !== "ok")
      throw new Error(
        result.status === "insufficient"
          ? "Saldo insuficiente na meta."
          : "Não foi possível atualizar a meta.",
      );
    return result.goal;
  });

export const deleteGoal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("goals").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const updateGoal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        title: z.string().trim().min(1).max(80),
        target_amount: z.number().positive(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("goals")
      .update({
        title: data.title,
        target_amount: data.target_amount,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const getProfile = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data } = await context.supabase
      .from("profiles")
      .select("display_name, theme")
      .eq("id", context.userId)
      .maybeSingle();
    return { display_name: data?.display_name ?? "Amigo", theme: data?.theme ?? "light" };
  });

export const updateProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        display_name: z.string().min(1).max(40).optional(),
        theme: z.enum(["light", "dark"]).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const patch: { display_name?: string; theme?: string; updated_at: string } = {
      updated_at: new Date().toISOString(),
    };
    if (data.display_name !== undefined) patch.display_name = data.display_name;
    if (data.theme !== undefined) patch.theme = data.theme;
    const { error } = await context.supabase
      .from("profiles")
      .update(patch)
      .eq("id", context.userId);

    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const getChatHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("chat_messages")
      .select("id, role, content, created_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    return latestChatMessages(
      (data ?? []).map((row) => ({
        id: row.id,
        role: row.role as "user" | "assistant",
        content: row.content,
        created_at: row.created_at,
      })),
    );
  });

export const restoreBackup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z.object({ raw: z.string().min(1), revision: z.string().min(1).optional() }).parse(input),
  )
  .handler(async ({ context, data }) =>
    restoreFinancialBackup(context.supabase, context.userId, data.raw, data.revision),
  );

export const exportBackup = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const rate = backupRateLimiter.check(context.userId);
    if (!rate.allowed) {
      throw new Error("Muitas exportações seguidas. Aguarde um minuto.");
    }
    const before = await revision(context.supabase);
    const collection = (
      table:
        | "transactions"
        | "goals"
        | "commitments"
        | "credit_cards"
        | "card_budgets"
        | "category_budgets"
        | "card_settlements",
    ) =>
      readAllById((after) => {
        const query = context.supabase
          .from(table)
          .select("*", { count: "exact" })
          .order("id")
          .limit(1000);
        return after ? query.gt("id", after) : query;
      }, true);
    const [
      transactions,
      goals,
      profile,
      commitments,
      creditCards,
      cardBudgets,
      categoryBudgets,
      cardSettlements,
      cashBalanceSettings,
      notificationPreferences,
    ] = await Promise.all([
      collection("transactions"),
      collection("goals"),
      context.supabase
        .from("profiles")
        .select("display_name, theme")
        .eq("id", context.userId)
        .maybeSingle(),
      collection("commitments"),
      collection("credit_cards"),
      collection("card_budgets"),
      collection("category_budgets"),
      collection("card_settlements"),
      context.supabase
        .from("cash_balance_settings")
        .select("opening_balance, activated_at, created_at, updated_at")
        .eq("user_id", context.userId)
        .maybeSingle(),
      context.supabase
        .from("notification_preferences")
        .select("daily_reminder_enabled, daily_reminder_time, timezone, created_at, updated_at")
        .eq("user_id", context.userId)
        .maybeSingle(),
    ]);

    for (const res of [profile, cashBalanceSettings, notificationPreferences]) {
      if (res.error) throw new Error(res.error.message);
    }

    if (before !== (await revision(context.supabase)))
      throw new Error("Os dados mudaram durante a exportação. Tente novamente.");
    return {
      version: 1,
      owner_id: context.userId,
      counts: {
        transactions: transactions.length,
        goals: goals.length,
        commitments: commitments.length,
        credit_cards: creditCards.length,
        card_budgets: cardBudgets.length,
        category_budgets: categoryBudgets.length,
        card_settlements: cardSettlements.length,
      },
      exported_at: new Date().toISOString(),
      profile: profile.data ?? null,
      transactions: transactions,
      goals: goals,
      commitments: commitments,
      credit_cards: creditCards,
      card_budgets: cardBudgets,
      category_budgets: categoryBudgets,
      card_settlements: cardSettlements,
      cash_balance_settings: cashBalanceSettings.data ?? null,
      notification_preferences: notificationPreferences.data ?? null,
    };
  });
