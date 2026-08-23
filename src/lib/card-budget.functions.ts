import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  createCreditCard,
  listCreditCards,
  renameCreditCard,
  setCreditCardActive,
} from "@/lib/credit-cards.server";
import {
  deleteCardBudget,
  getCardSpendByMonth,
  getCardBudgetSummary,
  listCardBudgets,
  upsertCardBudget,
} from "@/lib/card-budget-engine.server";
import { monthRange } from "@/lib/finance.server";
import { z } from "zod";
import { getLocalDateString } from "@/lib/local-date";
import { projectedInvoiceForNextRelevantDate } from "@/lib/projected-invoice.server";

const cardId = z.string().uuid();
const cardName = z.string().trim().min(1).max(60);
const money = z.number().finite().positive();
const optionalCycle = {
  closingDay: z.number().int().min(1).max(31).nullable().optional(),
  dueDay: z.number().int().min(1).max(31).nullable().optional(),
};

export const getCardBudgetsPageData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const periodStart = monthRange().start.slice(0, 10);
    const [cards, budgets, summaries, spends] = await Promise.all([
      listCreditCards(context.supabase, { includeInactive: true }),
      listCardBudgets(context.supabase, context.userId, periodStart),
      getCardBudgetSummary(context.supabase, context.userId, periodStart),
      getCardSpendByMonth(context.supabase, context.userId, periodStart),
    ]);
    const summaryByCard = new Map(summaries.map((summary) => [summary.cardId, summary]));
    const spendByCard = new Map(spends.map((spend) => [spend.cardId, spend.spentAmount]));
    const today = getLocalDateString();
    const cardsWithInvoice = await Promise.all(
      cards.map(async (card) => {
        const projected = await projectedInvoiceForNextRelevantDate(
          context.supabase,
          context.userId,
          card,
          today,
        );
        return { ...card, invoiceBillingDueDate: projected.targetDueDate };
      }),
    );
    return {
      periodStart,
      cards: cardsWithInvoice.map((card) => ({
        ...card,
        budget: summaryByCard.get(card.id) ?? null,
        spentAmount: spendByCard.get(card.id) ?? 0,
        hasBudget: budgets.some((budget) => budget.cardId === card.id),
      })),
    };
  });

export const createCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({ name: cardName, limitAmount: money.nullable().optional(), ...optionalCycle })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const card = await createCreditCard(context.supabase, context.userId, {
      name: data.name,
      closingDay: data.closingDay,
      dueDay: data.dueDay,
    });
    if (data.limitAmount != null) {
      try {
        await upsertCardBudget(context.supabase, context.userId, {
          cardId: card.id,
          limitAmount: data.limitAmount,
          period: monthRange().start,
        });
      } catch (error) {
        // Keep the successfully-created card visible if only its optional budget failed.
        throw new Error(
          error instanceof Error
            ? `Cartão criado, mas não consegui salvar o orçamento: ${error.message}`
            : "Cartão criado, mas não consegui salvar o orçamento.",
        );
      }
    }
    return card;
  });

export const renameCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: cardId, name: cardName }).parse(input))
  .handler(({ data, context }) =>
    renameCreditCard(context.supabase, context.userId, data.id, { name: data.name }),
  );

export const setCardActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: cardId, active: z.boolean() }).parse(input))
  .handler(({ data, context }) =>
    setCreditCardActive(context.supabase, context.userId, data.id, data.active),
  );

export const saveCardBudget = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ cardId, limitAmount: money }).parse(input))
  .handler(({ data, context }) =>
    upsertCardBudget(context.supabase, context.userId, {
      cardId: data.cardId,
      limitAmount: data.limitAmount,
      period: monthRange().start,
    }),
  );

export const removeCardBudget = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: cardId }).parse(input))
  .handler(({ data, context }) => deleteCardBudget(context.supabase, context.userId, data.id));
