import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { recordCardInvoicePayment } from "@/lib/card-invoice-payment.server";

const input = z.object({
  cardId: z.string().uuid(),
  billingDueDate: z.iso.date(),
  mode: z.enum(["SPECIFIC_AMOUNT", "REMAINING"]),
  expectedRemaining: z.number().positive().nullable(),
  requestedAmount: z.union([z.number(), z.string()]).nullable(),
  idempotencyKey: z.string().uuid(),
});

export const recordCardInvoicePaymentAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) => input.parse(value))
  .handler(async ({ context, data }) => {
    // The 26B RPC is intentionally unavailable until the remote migration is applied.
    // This boundary prevents a production V1 write or a call to a missing RPC.
    if (process.env["PARTIAL_SETTLEMENT_SCHEMA_ENABLED"] !== "true") {
      throw new Error("PARTIAL_SETTLEMENT_SCHEMA_UNAVAILABLE");
    }
    return recordCardInvoicePayment(context.supabase, {
      cardId: data.cardId,
      billingDueDate: data.billingDueDate,
      mode: data.mode,
      expectedRemaining: data.expectedRemaining,
      ...(data.requestedAmount === null ? {} : { requestedAmount: data.requestedAmount }),
      idempotencyKey: data.idempotencyKey,
    });
  });
