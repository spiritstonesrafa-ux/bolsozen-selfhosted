import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { monthRange, previousMonthRange } from "@/lib/finance.server";
import { getLocalDateString, shiftCivilDate } from "@/lib/local-date";
import { syncDueCommitments } from "@/lib/commitments.server";
import { z } from "zod";
import { latestChatMessages } from "@/lib/chat-history";
import { listCreditCards } from "@/lib/credit-cards.server";

export const getOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    // Gera automaticamente as cobranças recorrentes já vencidas ao abrir o app.
    await syncDueCommitments(supabase, userId);
    const current = monthRange();
    const previous = previousMonthRange();

    const [profileRes, monthRes, prevRes, goalsRes] = await Promise.all([
      supabase.from("profiles").select("display_name, theme").eq("id", userId).maybeSingle(),
      supabase
        .from("transactions")
        .select("kind, amount, category, description, occurred_at, id")
        .gte("occurred_at", current.start)
        .lte("occurred_at", current.end)
        .order("occurred_at", { ascending: false }),
      supabase
        .from("transactions")
        .select("kind, amount")
        .gte("occurred_at", previous.start)
        .lte("occurred_at", previous.end),
      supabase.from("goals").select("*").order("created_at", { ascending: false }),
    ]);

    const rows = monthRes.data ?? [];
    const income = rows
      .filter((r) => r.kind === "income")
      .reduce((sum, r) => sum + Number(r.amount), 0);
    const expense = rows
      .filter((r) => r.kind === "expense")
      .reduce((sum, r) => sum + Number(r.amount), 0);

    const prevRows = prevRes.data ?? [];
    const prevExpense = prevRows
      .filter((r) => r.kind === "expense")
      .reduce((sum, r) => sum + Number(r.amount), 0);

    const byCategory = new Map<string, number>();
    for (const row of rows) {
      if (row.kind !== "expense") continue;
      byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + Number(row.amount));
    }

    const todayISO = getLocalDateString();
    const todayRows = rows.filter((r) => r.occurred_at === todayISO);
    const today = {
      income: todayRows
        .filter((r) => r.kind === "income")
        .reduce((sum, r) => sum + Number(r.amount), 0),
      expense: todayRows
        .filter((r) => r.kind === "expense")
        .reduce((sum, r) => sum + Number(r.amount), 0),
      count: todayRows.length,
    };

    return {
      displayName: profileRes.data?.display_name ?? "Amigo",
      theme: profileRes.data?.theme ?? "light",
      income,
      expense,
      balance: income - expense,
      today,

      savings: Math.max(income - expense, 0),
      prevExpense,
      categories: [...byCategory.entries()]
        .map(([name, value]) => ({ name, value }))
        .sort((a, b) => b.value - a.value),
      recent: rows.slice(0, 5),
      goals: goalsRes.data ?? [],
    };
  });

export const listTransactions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        range: z.enum(["today", "week", "month"]).default("month"),
        search: z.string().default(""),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const startISO =
      data.range === "week"
        ? shiftCivilDate(getLocalDateString(), -6)
        : data.range === "month"
          ? shiftCivilDate(getLocalDateString(), -29)
          : getLocalDateString();

    let query = context.supabase
      .from("transactions")
      .select("*")
      .gte("occurred_at", startISO)
      .order("occurred_at", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(200);

    if (data.search.trim()) {
      const term = `%${data.search.trim()}%`;
      query = query.or(`description.ilike.${term},category.ilike.${term}`);
    }

    const { data: rows, error } = await query;
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

export const listFinancialHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        range: z.enum(["today", "week", "month"]).default("month"),
        search: z.string().default(""),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const startISO =
      data.range === "week"
        ? shiftCivilDate(getLocalDateString(), -6)
        : data.range === "month"
          ? shiftCivilDate(getLocalDateString(), -29)
          : getLocalDateString();
    const [transactionsResult, settlementsResult, cards] = await Promise.all([
      context.supabase
        .from("transactions")
        .select("*")
        .gte("occurred_at", startISO)
        .order("occurred_at", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(200),
      context.supabase
        .from("card_settlements")
        .select("id, card_id, billing_due_date, amount, paid_at")
        .gte("paid_at", `${startISO}T00:00:00.000Z`)
        .order("paid_at", { ascending: false })
        .limit(200),
      listCreditCards(context.supabase, { includeInactive: true }),
    ]);
    if (transactionsResult.error) throw new Error(transactionsResult.error.message);
    if (settlementsResult.error) throw new Error(settlementsResult.error.message);
    const term = data.search.trim().toLocaleLowerCase();
    const filteredTransactions = (transactionsResult.data ?? []).filter(
      (row) =>
        !term || `${row.description ?? ""} ${row.category}`.toLocaleLowerCase().includes(term),
    );
    const cardNames = new Map(cards.map((card) => [card.id, card.name]));
    const transactions = filteredTransactions.map((row) => ({
      ...row,
      historyType: "transaction" as const,
    }));
    const settlements = (settlementsResult.data ?? []).map((row) => ({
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
    }));
    return [...transactions, ...settlements].sort((a, b) => {
      const aDate = a.historyType === "transaction" ? `${a.occurred_at}T00:00:00` : a.paid_at;
      const bDate = b.historyType === "transaction" ? `${b.occurred_at}T00:00:00` : b.paid_at;
      return bDate.localeCompare(aDate);
    });
  });

export const deleteTransaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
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
  .inputValidator((input: unknown) =>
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
  .inputValidator((input: unknown) =>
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
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("goals").delete().eq("id", data.id);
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
  .inputValidator((input: unknown) =>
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
    const [transactions, goals, profile] = await Promise.all([
      context.supabase.from("transactions").select("*").order("occurred_at"),
      context.supabase.from("goals").select("*"),
      context.supabase
        .from("profiles")
        .select("display_name, theme")
        .eq("id", context.userId)
        .maybeSingle(),
    ]);
    return {
      exported_at: new Date().toISOString(),
      profile: profile.data ?? null,
      transactions: transactions.data ?? [],
      goals: goals.data ?? [],
    };
  });
