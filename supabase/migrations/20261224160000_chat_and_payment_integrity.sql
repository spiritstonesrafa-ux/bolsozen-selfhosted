begin;

-- A confirmation applies only to the version the user actually saw.
alter table public.transactions add column row_version uuid not null default gen_random_uuid();
create function public.rotate_transaction_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.row_version := gen_random_uuid();
  return new;
end $$;
create trigger rotate_transaction_version before update on public.transactions
  for each row execute function public.rotate_transaction_version();

-- Receipts survive edits and deletions without retaining a copy of the description.
create table public.chat_transaction_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  operation_id text not null check (length(operation_id) between 1 and 200),
  input_hash bytea not null,
  transaction_id uuid not null,
  primary key (user_id, operation_id)
);
alter table public.chat_transaction_receipts enable row level security;
revoke all on public.chat_transaction_receipts from public, anon, authenticated;
grant select, insert on public.chat_transaction_receipts to authenticated;
create policy own_receipts on public.chat_transaction_receipts to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create function public.create_chat_transaction(p_operation text, p_transaction jsonb) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  u uuid := auth.uid();
  fingerprint bytea := sha256(convert_to(p_transaction::text, 'UTF8'));
  receipt public.chat_transaction_receipts%rowtype;
  t public.transactions%rowtype;
  tx uuid;
begin
  if u is null or nullif(trim(p_operation),'') is null or p_transaction is null then
    raise exception 'Operação de chat inválida.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-tx:'||u::text||':'||p_operation,0));
  select * into receipt from public.chat_transaction_receipts
    where user_id=u and operation_id=p_operation;
  if found then
    if receipt.input_hash is distinct from fingerprint then
      raise exception 'Mensagem já usada com outros dados. Confira o Histórico.';
    end if;
    if not exists(select from public.transactions where id=receipt.transaction_id and user_id=u) then
      raise exception 'O lançamento dessa mensagem já foi excluído.';
    end if;
    return receipt.transaction_id;
  end if;
  t := jsonb_populate_record(null::public.transactions,p_transaction);
  insert into public.transactions(user_id,kind,amount,description,category,occurred_at,
    payment_method,card_id,billing_closing_date,billing_due_date)
  values (u,t.kind,t.amount,t.description,t.category,t.occurred_at,
    t.payment_method,t.card_id,t.billing_closing_date,t.billing_due_date) returning id into tx;
  insert into public.chat_transaction_receipts values (u,p_operation,fingerprint,tx);
  return tx;
end $$;
revoke all on function public.create_chat_transaction(text,jsonb) from public, anon;
grant execute on function public.create_chat_transaction(text,jsonb) to authenticated;

-- Legacy settlements have no reliable mode. Never infer one on replay.
alter table public.card_settlements add column payment_mode text
  check (payment_mode in ('REMAINING','SPECIFIC_AMOUNT'));
drop function public.record_card_invoice_payment(uuid,date,text,numeric,uuid);
create or replace function public.record_card_invoice_payment(
  p_card_id uuid,
  p_billing_due_date date,
  p_mode text,
  p_requested_amount numeric,
  p_idempotency_key uuid,
  p_expected_remaining numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_existing public.card_settlements%rowtype;
  v_created public.card_settlements%rowtype;
  v_gross numeric(12,2);
  v_paid_before numeric(12,2);
  v_remaining numeric(12,2);
  v_overpaid numeric(12,2);
  v_accepted numeric(12,2);
  v_status text;
  v_mode text := upper(trim(p_mode));
begin
  if v_user_id is null then
    raise exception using errcode = '28000', message = 'Autenticação necessária.';
  end if;

  if p_card_id is null or p_billing_due_date is null then
    raise exception using errcode = '22023', message = 'Alvo de fatura inválido.';
  end if;

  if v_mode is null or v_mode not in ('SPECIFIC_AMOUNT', 'REMAINING') then
    raise exception using errcode = '22023', message = 'Modo de pagamento inválido.';
  end if;

  if (v_mode = 'REMAINING' and (p_expected_remaining is null or p_expected_remaining <= 0 or p_requested_amount is not null))
     or (v_mode = 'SPECIFIC_AMOUNT' and p_expected_remaining is not null) then
    raise exception 'Confirmação de pagamento inválida. Atualize a fatura.';
  end if;

  if p_idempotency_key is null then
    raise exception using errcode = '22023', message = 'Chave de idempotência necessária.';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(
      'card-settlement-idempotency:' || v_user_id::text || ':' || p_idempotency_key::text,
      0
    )
  );

  select * into v_existing
    from public.card_settlements
   where user_id = v_user_id
     and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.payment_mode is distinct from v_mode
       or (v_mode = 'REMAINING' and v_existing.amount is distinct from p_expected_remaining)
       or v_existing.card_id <> p_card_id
       or v_existing.billing_due_date <> p_billing_due_date
       or (v_mode = 'SPECIFIC_AMOUNT'
           and (p_requested_amount is null or p_requested_amount <> v_existing.amount)) then
      raise exception using errcode = '23505', message = 'Chave de idempotência já usada para outra operação.';
    end if;

    select coalesce(sum(t.amount), 0)::numeric(12,2) into v_gross
      from public.transactions t
     where t.user_id = v_user_id
       and t.kind = 'expense'
       and t.payment_method = 'credit_card'
       and t.card_id = p_card_id
       and t.billing_due_date = p_billing_due_date;
    select coalesce(sum(s.amount), 0)::numeric(12,2) into v_paid_before
      from public.card_settlements s
     where s.user_id = v_user_id
       and s.card_id = p_card_id
       and s.billing_due_date = p_billing_due_date;
    v_remaining := greatest(v_gross - v_paid_before, 0)::numeric(12,2);
    v_overpaid := greatest(v_paid_before - v_gross, 0)::numeric(12,2);
    v_status := case
      when v_gross = 0 and v_paid_before = 0 then 'EMPTY'
      when v_paid_before > v_gross then 'ADJUSTMENT_REQUIRED'
      when v_paid_before = 0 then 'UNPAID'
      when v_paid_before < v_gross then 'PARTIALLY_PAID'
      else 'PAID'
    end;
    return jsonb_build_object(
      'settlementId', v_existing.id,
      'acceptedAmount', v_existing.amount,
      'gross', v_gross,
      'paid', v_paid_before,
      'remaining', v_remaining,
      'overpaid', v_overpaid,
      'status', v_status,
      'idempotentReplay', true
    );
  end if;

  perform 1
    from public.credit_cards c
   where c.id = p_card_id
     and c.user_id = v_user_id;
  if not found then
    raise exception using errcode = '42501', message = 'Cartão não pertence ao usuário.';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(
      'card-settlement-target:' || v_user_id::text || ':' || p_card_id::text || ':' || p_billing_due_date::text,
      0
    )
  );

  select coalesce(sum(t.amount), 0)::numeric(12,2) into v_gross
    from public.transactions t
   where t.user_id = v_user_id
     and t.kind = 'expense'
     and t.payment_method = 'credit_card'
     and t.card_id = p_card_id
     and t.billing_due_date = p_billing_due_date;
  select coalesce(sum(s.amount), 0)::numeric(12,2) into v_paid_before
    from public.card_settlements s
   where s.user_id = v_user_id
     and s.card_id = p_card_id
     and s.billing_due_date = p_billing_due_date;

  v_remaining := greatest(v_gross - v_paid_before, 0)::numeric(12,2);
  v_overpaid := greatest(v_paid_before - v_gross, 0)::numeric(12,2);
  if v_paid_before > v_gross then
    raise exception using errcode = 'P0001', message = 'Fatura em ajuste: pagamentos excedem o total.';
  end if;
  if v_gross = 0 or v_remaining = 0 then
    raise exception using errcode = 'P0002', message = 'Não há saldo de fatura para registrar.';
  end if;

  if v_mode = 'REMAINING' then
    if v_remaining is distinct from p_expected_remaining then
      raise exception 'O saldo restante mudou. Atualize a fatura e confirme o novo valor.';
    end if;
    v_accepted := v_remaining;
  else
    if p_requested_amount is null or p_requested_amount <= 0 then
      raise exception using errcode = '22023', message = 'O valor do pagamento deve ser maior que zero.';
    end if;
    if p_requested_amount <> round(p_requested_amount, 2) then
      raise exception using errcode = '22023', message = 'O valor do pagamento deve usar no máximo dois centavos.';
    end if;
    v_accepted := round(p_requested_amount, 2)::numeric(12,2);
    if v_accepted <= 0 or v_accepted > v_remaining then
      raise exception using errcode = '22003', message = 'O valor excede o saldo restante da fatura.';
    end if;
  end if;

  insert into public.card_settlements (user_id, card_id, billing_due_date, amount, idempotency_key, payment_mode)
  values (v_user_id, p_card_id, p_billing_due_date, v_accepted, p_idempotency_key, v_mode)
  returning * into v_created;

  v_paid_before := (v_paid_before + v_accepted)::numeric(12,2);
  v_remaining := greatest(v_gross - v_paid_before, 0)::numeric(12,2);
  v_overpaid := greatest(v_paid_before - v_gross, 0)::numeric(12,2);
  v_status := case
    when v_paid_before > v_gross then 'ADJUSTMENT_REQUIRED'
    when v_paid_before = v_gross then 'PAID'
    else 'PARTIALLY_PAID'
  end;
  return jsonb_build_object(
    'settlementId', v_created.id,
    'acceptedAmount', v_created.amount,
    'gross', v_gross,
    'paid', v_paid_before,
    'remaining', v_remaining,
    'overpaid', v_overpaid,
    'status', v_status,
    'idempotentReplay', false
  );
end;
$$;

revoke all on function public.record_card_invoice_payment(uuid, date, text, numeric, uuid, numeric) from public, anon;
grant execute on function public.record_card_invoice_payment(uuid, date, text, numeric, uuid, numeric) to authenticated;

commit;
