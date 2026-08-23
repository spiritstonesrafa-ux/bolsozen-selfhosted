ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS parceled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS installment_number integer,
  ADD COLUMN IF NOT EXISTS installment_total integer,
  ADD COLUMN IF NOT EXISTS installment_total_amount numeric;