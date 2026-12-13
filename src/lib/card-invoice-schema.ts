import { z } from "zod";

export const civilDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "A data da fatura deve estar no formato YYYY-MM-DD.")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "A data da fatura é inválida.");

export const cardInvoiceRequestSchema = z.object({
  cardId: z.string().uuid(),
  billingDueDate: civilDateSchema,
});

export type CardInvoiceRequest = z.infer<typeof cardInvoiceRequestSchema>;
