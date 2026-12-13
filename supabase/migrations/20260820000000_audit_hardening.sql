-- Additive audit hardening migration:
-- 1. Fix UTF-8 mojibake in record_card_invoice_payment error messages.
-- 2. Add ON DELETE CASCADE to credit_cards.user_id and card_budgets.user_id FKs
--    so user deletion in auth.users succeeds cleanly.

ALTER TABLE public.credit_cards
  DROP CONSTRAINT IF EXISTS credit_cards_user_id_fkey,
  ADD CONSTRAINT credit_cards_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public.card_budgets
  DROP CONSTRAINT IF EXISTS card_budgets_user_id_fkey,
  ADD CONSTRAINT card_budgets_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.record_card_invoice_payment(
  p_card_id UUID,
  p_billing_due_date DATE,
  p_mode TEXT,
  p_requested_amount NUMERIC,
  p_idempotency_key UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_existing public.card_settlements%ROWTYPE;
  v_created public.card_settlements%ROWTYPE;
  v_gross NUMERIC(12,2);
  v_paid_before NUMERIC(12,2);
  v_remaining NUMERIC(12,2);
  v_overpaid NUMERIC(12,2);
  v_accepted NUMERIC(12,2);
  v_status TEXT;
  v_mode TEXT := upper(trim(p_mode));
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '28000', MESSAGE = 'Autenticação necessária.';
  END IF;

  IF p_card_id IS NULL OR p_billing_due_date IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Alvo de fatura inválido.';
  END IF;

  IF v_mode NOT IN ('SPECIFIC_AMOUNT', 'REMAINING') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Modo de pagamento inválido.';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Chave de idempotência necessária.';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended(
        'card-settlement-idempotency:' || v_user_id::TEXT || ':' || p_idempotency_key::TEXT,
        0
      )
    );

    SELECT * INTO v_existing
      FROM public.card_settlements
     WHERE user_id = v_user_id
       AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing.card_id <> p_card_id
         OR v_existing.billing_due_date <> p_billing_due_date
         OR (v_mode = 'SPECIFIC_AMOUNT'
             AND (p_requested_amount IS NULL OR p_requested_amount <> v_existing.amount)) THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'Chave de idempotência já usada para outra operação.';
      END IF;

      SELECT COALESCE(SUM(t.amount), 0)::NUMERIC(12,2) INTO v_gross
        FROM public.transactions t
       WHERE t.user_id = v_user_id
         AND t.kind = 'expense'
         AND t.payment_method = 'credit_card'
         AND t.card_id = p_card_id
         AND t.billing_due_date = p_billing_due_date;
      SELECT COALESCE(SUM(s.amount), 0)::NUMERIC(12,2) INTO v_paid_before
        FROM public.card_settlements s
       WHERE s.user_id = v_user_id
         AND s.card_id = p_card_id
         AND s.billing_due_date = p_billing_due_date;
      v_remaining := GREATEST(v_gross - v_paid_before, 0)::NUMERIC(12,2);
      v_overpaid := GREATEST(v_paid_before - v_gross, 0)::NUMERIC(12,2);
      v_status := CASE
        WHEN v_gross = 0 AND v_paid_before = 0 THEN 'EMPTY'
        WHEN v_paid_before > v_gross THEN 'ADJUSTMENT_REQUIRED'
        WHEN v_paid_before = 0 THEN 'UNPAID'
        WHEN v_paid_before < v_gross THEN 'PARTIALLY_PAID'
        ELSE 'PAID'
      END;
      RETURN jsonb_build_object(
        'settlementId', v_existing.id,
        'acceptedAmount', v_existing.amount,
        'gross', v_gross,
        'paid', v_paid_before,
        'remaining', v_remaining,
        'overpaid', v_overpaid,
        'status', v_status,
        'idempotentReplay', TRUE
      );
    END IF;
  END IF;

  PERFORM 1
    FROM public.credit_cards c
   WHERE c.id = p_card_id
     AND c.user_id = v_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Cartão não pertence ao usuário.';
  END IF;

  -- There is no invoice row to lock. This transaction-scoped advisory lock
  -- serializes only this user's card/due-date settlement stream.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'card-settlement-target:' || v_user_id::TEXT || ':' || p_card_id::TEXT || ':' || p_billing_due_date::TEXT,
      0
    )
  );

  SELECT COALESCE(SUM(t.amount), 0)::NUMERIC(12,2) INTO v_gross
    FROM public.transactions t
   WHERE t.user_id = v_user_id
     AND t.kind = 'expense'
     AND t.payment_method = 'credit_card'
     AND t.card_id = p_card_id
     AND t.billing_due_date = p_billing_due_date;
  SELECT COALESCE(SUM(s.amount), 0)::NUMERIC(12,2) INTO v_paid_before
    FROM public.card_settlements s
   WHERE s.user_id = v_user_id
     AND s.card_id = p_card_id
     AND s.billing_due_date = p_billing_due_date;

  v_remaining := GREATEST(v_gross - v_paid_before, 0)::NUMERIC(12,2);
  v_overpaid := GREATEST(v_paid_before - v_gross, 0)::NUMERIC(12,2);
  IF v_paid_before > v_gross THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Fatura em ajuste: pagamentos excedem o total.';
  END IF;
  IF v_gross = 0 OR v_remaining = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Não há saldo de fatura para registrar.';
  END IF;

  IF v_mode = 'REMAINING' THEN
    IF p_requested_amount IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Pagamento restante não recebe valor do cliente.';
    END IF;
    v_accepted := v_remaining;
  ELSE
    IF p_requested_amount IS NULL OR p_requested_amount <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'O valor do pagamento deve ser maior que zero.';
    END IF;
    IF p_requested_amount <> round(p_requested_amount, 2) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'O valor do pagamento deve usar no máximo dois centavos.';
    END IF;
    v_accepted := round(p_requested_amount, 2)::NUMERIC(12,2);
    IF v_accepted <= 0 OR v_accepted > v_remaining THEN
      RAISE EXCEPTION USING ERRCODE = '22003', MESSAGE = 'O valor excede o saldo restante da fatura.';
    END IF;
  END IF;

  INSERT INTO public.card_settlements (user_id, card_id, billing_due_date, amount, idempotency_key)
  VALUES (v_user_id, p_card_id, p_billing_due_date, v_accepted, p_idempotency_key)
  RETURNING * INTO v_created;

  v_paid_before := (v_paid_before + v_accepted)::NUMERIC(12,2);
  v_remaining := GREATEST(v_gross - v_paid_before, 0)::NUMERIC(12,2);
  v_overpaid := GREATEST(v_paid_before - v_gross, 0)::NUMERIC(12,2);
  v_status := CASE
    WHEN v_paid_before > v_gross THEN 'ADJUSTMENT_REQUIRED'
    WHEN v_paid_before = v_gross THEN 'PAID'
    ELSE 'PARTIALLY_PAID'
  END;
  RETURN jsonb_build_object(
    'settlementId', v_created.id,
    'acceptedAmount', v_created.amount,
    'gross', v_gross,
    'paid', v_paid_before,
    'remaining', v_remaining,
    'overpaid', v_overpaid,
    'status', v_status,
    'idempotentReplay', FALSE
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_card_invoice_payment(UUID, DATE, TEXT, NUMERIC, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_card_invoice_payment(UUID, DATE, TEXT, NUMERIC, UUID) TO authenticated;
