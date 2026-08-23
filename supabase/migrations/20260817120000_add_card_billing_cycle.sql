-- 24B: nullable card billing configuration and transaction snapshots.
-- Existing cards and transactions intentionally remain unconfigured.

ALTER TABLE public.credit_cards
  ADD COLUMN closing_day SMALLINT,
  ADD COLUMN due_day SMALLINT;

ALTER TABLE public.credit_cards
  ADD CONSTRAINT credit_cards_closing_day_check
    CHECK (closing_day IS NULL OR closing_day BETWEEN 1 AND 31),
  ADD CONSTRAINT credit_cards_due_day_check
    CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 31);

ALTER TABLE public.transactions
  ADD COLUMN billing_closing_date DATE,
  ADD COLUMN billing_due_date DATE;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_billing_snapshot_check
    CHECK (
      (billing_closing_date IS NULL AND billing_due_date IS NULL)
      OR (
        billing_closing_date IS NOT NULL
        AND billing_due_date IS NOT NULL
        AND billing_due_date > billing_closing_date
        AND kind = 'expense'
        AND payment_method = 'credit_card'
        AND card_id IS NOT NULL
      )
    );

CREATE INDEX transactions_user_billing_due_idx
  ON public.transactions (user_id, billing_due_date)
  WHERE billing_due_date IS NOT NULL;

CREATE INDEX transactions_user_card_billing_due_idx
  ON public.transactions (user_id, card_id, billing_due_date)
  WHERE billing_due_date IS NOT NULL;
