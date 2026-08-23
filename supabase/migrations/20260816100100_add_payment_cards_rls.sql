-- 23B1B: client access is authenticated and ownership constrained by RLS.

REVOKE ALL ON public.credit_cards FROM PUBLIC, anon;
REVOKE ALL ON public.card_budgets FROM PUBLIC, anon;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.credit_cards FROM authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.card_budgets FROM authenticated;

GRANT SELECT, INSERT, UPDATE ON public.credit_cards TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.card_budgets TO authenticated;

ALTER TABLE public.credit_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.card_budgets ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own credit cards select" ON public.credit_cards
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "own credit cards insert" ON public.credit_cards
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own credit cards update" ON public.credit_cards
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own card budgets select" ON public.card_budgets
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "own card budgets insert" ON public.card_budgets
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own card budgets update" ON public.card_budgets
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "own card budgets delete" ON public.card_budgets
  FOR DELETE TO authenticated USING (auth.uid() = user_id);
