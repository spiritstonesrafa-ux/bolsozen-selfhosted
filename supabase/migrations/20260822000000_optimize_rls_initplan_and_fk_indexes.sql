-- Optimize all 29 public RLS policies to use (select auth.uid()) so Postgres
-- evaluates auth.uid() once per statement (InitPlan) instead of per row,
-- and add covering B-tree indexes for unindexed foreign keys on goals and transactions.

-- profiles (uses id)
ALTER POLICY "own profile" ON public.profiles
  USING ((select auth.uid()) = id)
  WITH CHECK ((select auth.uid()) = id);

-- transactions
ALTER POLICY "own transactions" ON public.transactions
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- goals
ALTER POLICY "own goals" ON public.goals
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- chat_messages
ALTER POLICY "own messages" ON public.chat_messages
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- commitments
ALTER POLICY "own commitments" ON public.commitments
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- category_budgets
ALTER POLICY "own category budgets" ON public.category_budgets
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- notification_preferences
ALTER POLICY "own notification preferences select" ON public.notification_preferences
  USING ((select auth.uid()) = user_id);
ALTER POLICY "own notification preferences insert" ON public.notification_preferences
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own notification preferences update" ON public.notification_preferences
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own notification preferences delete" ON public.notification_preferences
  USING ((select auth.uid()) = user_id);

-- push_subscriptions
ALTER POLICY "own push subscriptions select" ON public.push_subscriptions
  USING ((select auth.uid()) = user_id);
ALTER POLICY "own push subscriptions insert" ON public.push_subscriptions
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own push subscriptions update" ON public.push_subscriptions
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own push subscriptions delete" ON public.push_subscriptions
  USING ((select auth.uid()) = user_id);

-- credit_cards
ALTER POLICY "own credit cards select" ON public.credit_cards
  USING ((select auth.uid()) = user_id);
ALTER POLICY "own credit cards insert" ON public.credit_cards
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own credit cards update" ON public.credit_cards
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- card_budgets
ALTER POLICY "own card budgets select" ON public.card_budgets
  USING ((select auth.uid()) = user_id);
ALTER POLICY "own card budgets insert" ON public.card_budgets
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own card budgets update" ON public.card_budgets
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own card budgets delete" ON public.card_budgets
  USING ((select auth.uid()) = user_id);

-- card_settlements
ALTER POLICY "own card settlements select" ON public.card_settlements
  USING ((select auth.uid()) = user_id);
ALTER POLICY "own card settlements insert" ON public.card_settlements
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own card settlements update" ON public.card_settlements
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own card settlements delete" ON public.card_settlements
  USING ((select auth.uid()) = user_id);

-- cash_balance_settings
ALTER POLICY "own cash balance settings select" ON public.cash_balance_settings
  USING ((select auth.uid()) = user_id);
ALTER POLICY "own cash balance settings insert" ON public.cash_balance_settings
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own cash balance settings update" ON public.cash_balance_settings
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);
ALTER POLICY "own cash balance settings delete" ON public.cash_balance_settings
  USING ((select auth.uid()) = user_id);

-- Covering indexes for unindexed foreign keys
CREATE INDEX IF NOT EXISTS goals_user_id_idx
  ON public.goals (user_id);

CREATE INDEX IF NOT EXISTS transactions_commitment_id_idx
  ON public.transactions (commitment_id);
