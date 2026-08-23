import type { AuthedClient } from "@/lib/finance.server";
import { assertActiveOwnedCreditCard } from "@/lib/credit-cards.server";
import { validatePaymentSelection, type PaymentSelection } from "@/lib/payment-methods";

/**
 * Validates payment metadata before a future transaction create/edit write.
 * Kept separate from the AI tool schemas until the Zen integration phase.
 */
export async function validateTransactionPayment(
  supabase: AuthedClient,
  userId: string,
  input: PaymentSelection,
): Promise<PaymentSelection> {
  const selection = validatePaymentSelection(input);
  if (selection.paymentMethod === "credit_card" && selection.cardId) {
    await assertActiveOwnedCreditCard(supabase, userId, selection.cardId);
  }
  return selection;
}
