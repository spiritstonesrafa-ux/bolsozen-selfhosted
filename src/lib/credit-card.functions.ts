import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import {
  createCreditCard,
  listCreditCards,
  renameCreditCard,
  setCreditCardActive,
  updateCreditCardCycle,
} from "@/lib/credit-cards.server";

const nameInput = z.object({ name: z.string() });
const cardIdInput = z.object({ cardId: z.string().uuid() });
const optionalCycle = {
  closingDay: z.number().int().min(1).max(31).nullable().optional(),
  dueDay: z.number().int().min(1).max(31).nullable().optional(),
};
const cardCycleInput = cardIdInput.extend({
  ...optionalCycle,
});

export const getCreditCards = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(({ context }) => listCreditCards(context.supabase, { includeInactive: true }));

export const addCreditCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => nameInput.extend(optionalCycle).parse(input))
  .handler(({ context, data }) => createCreditCard(context.supabase, context.userId, data));

export const renameOwnedCreditCard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => cardIdInput.merge(nameInput).parse(input))
  .handler(({ context, data }) =>
    renameCreditCard(context.supabase, context.userId, data.cardId, data),
  );

export const setOwnedCreditCardActive = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => cardIdInput.extend({ active: z.boolean() }).parse(input))
  .handler(({ context, data }) =>
    setCreditCardActive(context.supabase, context.userId, data.cardId, data.active),
  );

export const updateOwnedCreditCardCycle = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => cardCycleInput.parse(input))
  .handler(({ context, data }) =>
    updateCreditCardCycle(context.supabase, context.userId, data.cardId, data),
  );
