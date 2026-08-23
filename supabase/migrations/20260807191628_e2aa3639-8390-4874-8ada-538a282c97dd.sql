CREATE TABLE public.commitments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  commitment_type text NOT NULL DEFAULT 'recurring',
  transaction_kind text NOT NULL DEFAULT 'expense',
  description text NOT NULL,
  category text NOT NULL DEFAULT 'Outros',
  amount numeric NOT NULL,
  frequency text,
  due_day integer,
  installment_total integer,
  installment_current integer,
  installment_total_amount numeric,
  first_charge_at date,
  next_charge_at date,
  last_charge_at date,
  active boolean NOT NULL DEFAULT true,
  auto_generate boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.commitments TO authenticated;
GRANT ALL ON public.commitments TO service_role;

ALTER TABLE public.commitments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own commitments" ON public.commitments FOR ALL TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

CREATE INDEX commitments_user_next_idx ON public.commitments (user_id, active, next_charge_at);

ALTER TABLE public.transactions
  ADD COLUMN commitment_id uuid REFERENCES public.commitments(id) ON DELETE SET NULL,
  ADD COLUMN period_key text,
  ADD COLUMN recurrence_label text;

CREATE UNIQUE INDEX transactions_commitment_period_idx
  ON public.transactions (user_id, commitment_id, period_key)
  WHERE commitment_id IS NOT NULL AND period_key IS NOT NULL;