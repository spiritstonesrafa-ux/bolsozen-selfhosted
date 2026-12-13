import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { getLocalDateString, shiftCivilDate } from "@/lib/local-date";
import { z } from "zod";
import { latestChatMessages } from "@/lib/chat-history";
import { listCreditCards } from "@/lib/credit-cards.server";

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
    const monthBounds = data.month ? monthEndISO(data.month) : null;
    const startISO = monthBounds
      ? monthBounds.start
      : data.range === "week"
        ? shiftCivilDate(getLocalDateString(), -6)
        : data.range === "month"
          ? shiftCivilDate(getLocalDateString(), -29)
          : getLocalDateString();

    let txQuery = context.supabase.from("transactions").select("*").gte("occurred_at", startISO);
    if (monthBounds) txQuery = txQuery.lte("occurred_at", monthBounds.end);

    let settlementQuery = context.supabase
      .from("card_settlements")
      .select("id, card_id, billing_due_date, amount, paid_at")
      .gte("paid_at", `${startISO}T00:00:00.000Z`);
    if (monthBounds) {
      settlementQuery = settlementQuery.lte("paid_at", `${monthBounds.end}T23:59:59.999Z`);
    }

    const [transactionsResult, settlementsResult, cards] = await Promise.all([
      txQuery
        .order("occurred_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(200),
      settlementQuery.order("paid_at", { ascending: false }).limit(200),
      listCreditCards(context.supabase, { includeInactive: true }),
    ]);
    if (transactionsResult.error) throw new Error(transactionsResult.error.message);
    if (settlementsResult.error) throw new Error(settlementsResult.error.message);
    const term = data.search.trim().toLocaleLowerCase();
    const categoryFilter = data.category.trim();
    const filteredTransactions = (transactionsResult.data ?? []).filter((row) => {
      if (data.kind !== "all" && row.kind !== data.kind) return false;
      if (categoryFilter && row.category !== categoryFilter) return false;
      if (term && !`${row.description ?? ""} ${row.category}`.toLocaleLowerCase().includes(term)) {
        return false;
      }
      return true;
    });
    const cardNames = new Map(cards.map((card) => [card.id, card.name]));
    const transactions = filteredTransactions.map((row) => ({
      ...row,
      historyType: "transaction" as const,
    }));
    const includeSettlements =
      data.kind !== "income" && (!categoryFilter || categoryFilter === "Pagamento de fatura");
    const settlements = includeSettlements
      ? (settlementsResult.data ?? [])
          .map((row) => ({
            id: row.id,
            historyType: "card_settlement" as const,
            kind: "settlement" as const,
            amount: row.amount,
            card_id: row.card_id,
            card_name: cardNames.get(row.card_id) ?? "Cartão",
            billing_due_date: row.billing_due_date,
            paid_at: row.paid_at,
            description: `Pagamento da fatura ${cardNames.get(row.card_id) ?? "do cartão"}`,
            category: "Pagamento de fatura",
          }))
          .filter(
            (row) =>
              !term ||
              `${row.description} ${row.category} ${row.card_name}`
                .toLocaleLowerCase()
                .includes(term),
          )
      : [];
    return [...transactions, ...settlements].sort((a, b) => {
      const aDate = a.historyType === "transaction" ? `${a.occurred_at}T00:00:00` : a.paid_at;
      const bDate = b.historyType === "transaction" ? `${b.occurred_at}T00:00:00` : b.paid_at;
      return bDate.localeCompare(aDate);
    });
  });

export const createManualTransaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) =>
    z
      .object({
        kind: z.enum(["income", "expense"]),
        description: z.string().trim().min(1).max(120),
        amount: z.number().positive(),
        category: z.string().trim().min(1).max(40),
        occurred_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        payment_method: z.enum(["pix", "cash", "debit_card"]).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("transactions").insert({
      user_id: context.userId,
      kind: data.kind,
      description: data.description,
      amount: data.amount,
      category: data.category,
      occurred_at: data.occurred_at,
      payment_method: data.kind === "expense" ? (data.payment_method ?? null) : null,
    });
    if (error) throw new Error(error.message);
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
        amount: z.number().positive(),
        category: z.string().trim().min(1).max(40),
        occurred_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: existing, error: readError } = await context.supabase
      .from("transactions")
      .select("id, parceled, card_id, amount, kind")
      .eq("id", data.id)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!existing) throw new Error("Lançamento não encontrado.");
    if (
      existing.parceled &&
      (Number(existing.amount) !== data.amount || existing.kind !== data.kind)
    ) {
      throw new Error("Lançamentos parcelados só permitem editar descrição, categoria ou data.");
    }
    if (existing.card_id && data.kind === "income") {
      throw new Error("Compra no cartão não pode ser alterada para receita.");
    }
    const { error } = await context.supabase
      .from("transactions")
      .update({
        kind: data.kind,
        description: data.description,
        amount: data.amount,
        category: data.category,
        occurred_at: data.occurred_at,
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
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
    const { data, error } = await context.supabase
      .from("goals")
      .select("*")
      .order("completed", { ascending: true })
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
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
    z.object({ id: z.string().uuid(), amount: z.number() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { data: goal, error: readError } = await context.supabase
      .from("goals")
      .select("target_amount, saved_amount")
      .eq("id", data.id)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!goal) throw new Error("Meta não encontrada");

    const saved = Math.max(0, Number(goal.saved_amount) + data.amount);
    const { error } = await context.supabase
      .from("goals")
      .update({ saved_amount: saved, completed: saved >= Number(goal.target_amount) })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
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
    const { data: goal, error: readError } = await context.supabase
      .from("goals")
      .select("saved_amount")
      .eq("id", data.id)
      .maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!goal) throw new Error("Meta não encontrada.");

    const { error } = await context.supabase
      .from("goals")
      .update({
        title: data.title,
        target_amount: data.target_amount,
        completed: Number(goal.saved_amount) >= data.target_amount,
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

export const exportBackup = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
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
      context.supabase.from("transactions").select("*").order("occurred_at"),
      context.supabase.from("goals").select("*"),
      context.supabase
        .from("profiles")
        .select("display_name, theme")
        .eq("id", context.userId)
        .maybeSingle(),
      context.supabase.from("commitments").select("*").order("created_at"),
      context.supabase.from("credit_cards").select("*").order("created_at"),
      context.supabase.from("card_budgets").select("*").order("period_start"),
      context.supabase.from("category_budgets").select("*").order("period_start"),
      context.supabase.from("card_settlements").select("*").order("paid_at"),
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

    for (const res of [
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
    ]) {
      if (res.error) throw new Error(res.error.message);
    }

    return {
      exported_at: new Date().toISOString(),
      profile: profile.data ?? null,
      transactions: transactions.data ?? [],
      goals: goals.data ?? [],
      commitments: commitments.data ?? [],
      credit_cards: creditCards.data ?? [],
      card_budgets: cardBudgets.data ?? [],
      category_budgets: categoryBudgets.data ?? [],
      card_settlements: cardSettlements.data ?? [],
      cash_balance_settings: cashBalanceSettings.data ?? null,
      notification_preferences: notificationPreferences.data ?? null,
    };
  });
