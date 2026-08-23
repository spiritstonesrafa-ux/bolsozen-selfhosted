import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { cardInvoiceRequestSchema, loadCardInvoice } from "@/lib/card-invoice-read-model.server";

export const getCardInvoice = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => cardInvoiceRequestSchema.parse(input))
  .handler(({ context, data }) => loadCardInvoice(context.supabase, context.userId, data));
