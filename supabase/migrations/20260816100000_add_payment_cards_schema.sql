-- 23B1A: additive payment/card schema. Existing rows remain NULL/NULL.

CREATE TABLE public.credit_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);

CREATE UNIQUE INDEX credit_cards_user_name_unique
  ON public.credit_cards (user_id, lower(btrim(name)));

ALTER TABLE public.transactions
  ADD COLUMN payment_method TEXT,
  ADD COLUMN card_id UUID;

ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_payment_method_check
    CHECK (payment_method IS NULL OR payment_method IN ('pix', 'cash', 'debit_card', 'credit_card')),
  ADD CONSTRAINT transactions_payment_card_check
    CHECK (
      (payment_method IS NULL AND card_id IS NULL)
      OR (payment_method = 'credit_card' AND card_id IS NOT NULL AND kind = 'expense')
      OR (payment_method IN ('pix', 'cash', 'debit_card') AND card_id IS NULL)
    ),
  ADD CONSTRAINT transactions_card_user_fkey
    FOREIGN KEY (card_id, user_id) REFERENCES public.credit_cards (id, user_id);

ALTER TABLE public.commitments
  ADD COLUMN payment_method TEXT,
  ADD COLUMN card_id UUID;

ALTER TABLE public.commitments
  ADD CONSTRAINT commitments_payment_method_check
    CHECK (payment_method IS NULL OR payment_method IN ('pix', 'cash', 'debit_card', 'credit_card')),
  ADD CONSTRAINT commitments_payment_card_check
    CHECK (
      (payment_method IS NULL AND card_id IS NULL)
      OR (payment_method = 'credit_card' AND card_id IS NOT NULL AND transaction_kind = 'expense')
      OR (payment_method IN ('pix', 'cash', 'debit_card') AND card_id IS NULL)
    ),
  ADD CONSTRAINT commitments_card_user_fkey
    FOREIGN KEY (card_id, user_id) REFERENCES public.credit_cards (id, user_id);

CREATE TABLE public.card_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id),
  card_id UUID NOT NULL,
  limit_amount NUMERIC(12,2) NOT NULL CHECK (limit_amount > 0),
  period_start DATE NOT NULL CHECK (period_start = date_trunc('month', period_start)::date),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, card_id, period_start),
  CONSTRAINT card_budgets_card_user_fkey
    FOREIGN KEY (card_id, user_id) REFERENCES public.credit_cards (id, user_id)
);

CREATE INDEX credit_cards_user_active_idx
  ON public.credit_cards (user_id, active);

CREATE INDEX transactions_user_card_date_idx
  ON public.transactions (user_id, card_id, occurred_at DESC);

CREATE INDEX card_budgets_user_period_idx
  ON public.card_budgets (user_id, period_start);

CREATE INDEX card_budgets_card_period_idx
  ON public.card_budgets (card_id, period_start);
