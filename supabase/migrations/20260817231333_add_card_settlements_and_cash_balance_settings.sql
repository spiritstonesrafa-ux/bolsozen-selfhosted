-- 25B: isolated foundation for post-cutover cash tracking and card settlements.
-- No historical rows are inserted or updated.

CREATE TABLE public.card_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  card_id UUID NOT NULL,
  billing_due_date DATE NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT card_settlements_card_user_fkey
    FOREIGN KEY (card_id, user_id) REFERENCES public.credit_cards (id, user_id),
  CONSTRAINT card_settlements_user_card_due_unique
    UNIQUE (user_id, card_id, billing_due_date)
);

CREATE INDEX card_settlements_user_paid_idx
  ON public.card_settlements (user_id, paid_at DESC);

CREATE INDEX card_settlements_user_card_due_idx
  ON public.card_settlements (user_id, card_id, billing_due_date);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.card_settlements TO authenticated;
GRANT ALL ON public.card_settlements TO service_role;

ALTER TABLE public.card_settlements ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own card settlements select" ON public.card_settlements
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "own card settlements insert" ON public.card_settlements
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own card settlements update" ON public.card_settlements
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own card settlements delete" ON public.card_settlements
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE TABLE public.cash_balance_settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  opening_balance NUMERIC(12,2) NOT NULL CHECK (opening_balance >= 0),
  activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_balance_settings TO authenticated;
GRANT ALL ON public.cash_balance_settings TO service_role;

ALTER TABLE public.cash_balance_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own cash balance settings select" ON public.cash_balance_settings
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "own cash balance settings insert" ON public.cash_balance_settings
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own cash balance settings update" ON public.cash_balance_settings
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own cash balance settings delete" ON public.cash_balance_settings
  FOR DELETE TO authenticated USING (auth.uid() = user_id);
