import type { AuthedClient } from "./finance.server";
import { getLocalDateString } from "./local-date";
import { financialDateSchema, positiveAmountSchema } from "./financial-validation";
import { resolveBillingSnapshot } from "./billing-snapshot.server";
import { assertPostCutoverCashMovement } from "./cash-balance.server";

export async function createTransaction(
  supabase: AuthedClient,
  userId: string,
  input: {
    kind: "expense" | "income";
    amount: number;
    category: string;
    description: string;
    occurredAt?: string;
    paymentMethod?: "pix" | "cash" | "debit_card" | "credit_card" | null;
    cardId?: string | null;
  },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const amount = positiveAmountSchema.safeParse(input.amount);
  const date = financialDateSchema.safeParse(input.occurredAt ?? getLocalDateString());
  if (!input.category.trim() || !amount.success || !date.success || !date.data) {
    return { ok: false, error: "Dados financeiros inv\u00e1lidos." };
  }
  try {
    await assertPostCutoverCashMovement(supabase, userId, {
      kind: input.kind,
      amount: amount.data,
      paymentMethod: input.paymentMethod ?? null,
      occurredAt: date.data,
    });
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Movimentação anterior ao acompanhamento de caixa.",
    };
  }
  let billing;
  try {
    billing = await resolveBillingSnapshot(supabase, userId, {
      kind: input.kind,
      paymentMethod: input.paymentMethod ?? null,
      cardId: input.cardId ?? null,
      occurredAt: date.data,
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Cartão inválido." };
  }
  const { data, error } = await supabase
    .from("transactions")
    .insert({
      user_id: userId,
      kind: input.kind,
      amount: amount.data,
      category: input.category.trim(),
      description: input.description,
      occurred_at: date.data,
      parceled: false,
      installment_number: null,
      installment_total: null,
      installment_total_amount: null,
      payment_method: input.paymentMethod ?? null,
      card_id: input.cardId ?? null,
      ...billing,
    } as never)
    .select("id")
    .maybeSingle();
  if (error || !data?.id) {
    return { ok: false, error: error?.message ?? "N\u00e3o foi poss\u00edvel persistir." };
  }
  return { ok: true, id: data.id };
}
