import { z } from "zod";
import {
  financialCategorySchema,
  positiveAmountSchema,
  normalizeFinancialDate,
} from "./financial-validation";
export const manualAmountSchema = positiveAmountSchema.refine(
  (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
  { message: "Informe no máximo duas casas decimais." },
);

export const manualTransactionSchema = z.object({
  operationId: z.string().uuid(),
  kind: z.enum(["income", "expense"]),
  description: z.string().trim().min(1).max(120),
  amount: manualAmountSchema,
  category: financialCategorySchema,
  occurred_at: z.string().refine((v) => normalizeFinancialDate(v) === v, "Data inválida."),
  payment_method: z.enum(["pix", "cash", "debit_card"]).nullable().optional(),
});
export type ManualTransaction = z.infer<typeof manualTransactionSchema>;
