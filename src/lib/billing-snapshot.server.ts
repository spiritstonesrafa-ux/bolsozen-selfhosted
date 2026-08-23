import type { AuthedClient } from "@/lib/finance.server";
import { getOwnedCreditCard } from "@/lib/credit-cards.server";
import { buildBillingSnapshot, type CardCycleConfig } from "@/lib/billing-cycle";
import type { PaymentMethod } from "@/lib/payment-methods";

export type BillingSnapshotFields = {
  billing_closing_date: string | null;
  billing_due_date: string | null;
};

export type BillingSnapshotInput = {
  kind: string;
  paymentMethod: PaymentMethod | null;
  cardId: string | null;
  occurredAt: string;
};

export function emptyBillingSnapshot(): BillingSnapshotFields {
  return { billing_closing_date: null, billing_due_date: null };
}

export function billingSnapshotForCard(
  input: BillingSnapshotInput,
  cardCycle: CardCycleConfig | null | undefined,
): BillingSnapshotFields {
  if (
    input.kind !== "expense" ||
    input.paymentMethod !== "credit_card" ||
    !input.cardId ||
    !cardCycle?.closingDay ||
    !cardCycle.dueDay
  ) {
    return emptyBillingSnapshot();
  }
  const snapshot = buildBillingSnapshot({
    occurredAt: input.occurredAt,
    paymentMethod: input.paymentMethod,
    cardCycle,
  });
  return snapshot
    ? {
        billing_closing_date: snapshot.closingDate,
        billing_due_date: snapshot.dueDate,
      }
    : emptyBillingSnapshot();
}

export async function resolveBillingSnapshot(
  supabase: AuthedClient,
  userId: string,
  input: BillingSnapshotInput,
  options: { requireActive?: boolean } = {},
): Promise<BillingSnapshotFields> {
  if (input.kind !== "expense" || input.paymentMethod !== "credit_card" || !input.cardId) {
    return emptyBillingSnapshot();
  }
  const card = await getOwnedCreditCard(supabase, userId, input.cardId, {
    requireActive: options.requireActive ?? true,
  });
  return billingSnapshotForCard(input, {
    closingDay: card.closingDay,
    dueDay: card.dueDay,
  });
}
