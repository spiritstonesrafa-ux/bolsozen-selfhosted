begin;

-- 1. Covering indexes for composite (card_id, user_id) foreign keys.
create index if not exists card_budgets_card_user_idx
  on public.card_budgets (card_id, user_id);
create index if not exists card_settlements_card_user_idx
  on public.card_settlements (card_id, user_id);
create index if not exists commitments_card_user_idx
  on public.commitments (card_id, user_id) where card_id is not null;
create index if not exists transactions_card_user_idx
  on public.transactions (card_id, user_id) where card_id is not null;

-- 2. Enforce minimum one-cent amount on commitments.
alter table public.commitments
  add constraint commitments_amount_positive check (amount >= 0.01) not valid;
alter table public.commitments validate constraint commitments_amount_positive;

-- 3. Strengthen guard_paid_cycle to lock INSERT and block DELETE / financial UPDATE
--    on credit-card expenses belonging to a cycle with recorded settlements.
create or replace function public.guard_paid_cycle() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare target record;
begin
  if tg_op = 'INSERT' then
    if new.kind = 'expense' and new.payment_method = 'credit_card'
       and new.card_id is not null and new.billing_due_date is not null then
      perform pg_advisory_xact_lock(hashtextextended(
        'card-settlement-target:'||new.user_id::text||':'||new.card_id::text||':'||new.billing_due_date::text,0));
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.kind = 'expense' and old.payment_method = 'credit_card'
       and old.card_id is not null and old.billing_due_date is not null then
      perform pg_advisory_xact_lock(hashtextextended(
        'card-settlement-target:'||old.user_id::text||':'||old.card_id::text||':'||old.billing_due_date::text,0));
      if exists(select from public.card_settlements where user_id = old.user_id
        and card_id = old.card_id and billing_due_date = old.billing_due_date) then
        raise exception 'Não é possível excluir compra de fatura com pagamento registrado.';
      end if;
    end if;
    return old;
  end if;

  if (old.card_id, old.billing_due_date) is not distinct from (new.card_id, new.billing_due_date)
     and not (
       (old.kind = 'expense' and old.payment_method = 'credit_card' and old.card_id is not null and old.billing_due_date is not null)
       and (old.amount is distinct from new.amount or old.kind is distinct from new.kind or old.payment_method is distinct from new.payment_method)
     ) then
    return new;
  end if;

  for target in
    select distinct * from (values (old.card_id, old.billing_due_date), (new.card_id, new.billing_due_date)) as t(card, due)
    where due is not null and card is not null order by card, due
  loop
    perform pg_advisory_xact_lock(hashtextextended(
      'card-settlement-target:'||old.user_id::text||':'||target.card::text||':'||target.due::text,0));
    if exists(select from public.card_settlements where user_id = old.user_id
      and card_id = target.card and billing_due_date = target.due) then
      raise exception 'Não é possível alterar ou transferir a compra em fatura com pagamento registrado.';
    end if;
  end loop;
  return new;
end $$;

create or replace trigger guard_paid_cycle
  before insert or delete or update of card_id, billing_due_date, amount, kind, payment_method
  on public.transactions
  for each row execute function public.guard_paid_cycle();

-- 4. Harden apply_commitment_event:
--    - Reject NULL advance.next_charge_at in skipOld
--    - Advance recurring next_charge_at on idempotent replay when expected date matches
create or replace function public.apply_commitment_event(p_request jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  u uuid:=auth.uid();
  purchase jsonb:=p_request->'purchase';
  expected jsonb:=p_request->'expected';
  movement jsonb:=p_request->'transaction';
  advance jsonb:=p_request->'advance';
  c public.commitments%rowtype;
  t public.transactions%rowtype;
  tx uuid;
  period text;
  due date;
  cutoff date;
  done boolean;
  total_cents numeric;
  regular_cents numeric;
  charge_cents numeric;
  skip_old boolean:=coalesce((p_request->>'skipOld')::boolean,false);
begin
  if u is null then raise exception 'Usuário ausente.'; end if;
  if purchase is not null then
    perform pg_advisory_xact_lock(hashtextextended('installments:'||u::text,0));
    select * into c from public.commitments where user_id=u and operation_id=purchase->>'operation_id';
    if found then
      if c.operation_input is distinct from purchase then
        raise exception 'Operação reutilizada com dados diferentes ou sem recibo. Confira a Agenda.';
      end if;
      select id into tx from public.transactions where user_id=u and commitment_id=c.id
        and period_key='p'||(purchase->>'installment_current');
      if tx is null and (purchase->>'next_charge_at')::date <= (now() at time zone 'America/Sao_Paulo')::date then
        raise exception 'Parcela pendente. Confira a Agenda antes de repetir a compra.';
      end if;
      return jsonb_build_object('id',c.id,'replayed',true,'tx',tx,'current',c.installment_current);
    end if;
    c:=jsonb_populate_record(null::public.commitments,purchase);
    if c.operation_id is null or c.commitment_type is distinct from 'installment'
       or c.installment_total is null or c.installment_total<2
       or c.installment_current is null or c.installment_current not between 1 and c.installment_total
       or c.amount<=0 or round(coalesce(c.installment_total_amount,c.amount*c.installment_total)*100)<c.installment_total
       or c.next_charge_at is null or c.first_charge_at is null then raise exception 'Parcelamento inválido.'; end if;
    if not coalesce((p_request->>'confirmed')::boolean,false) and exists(
      select from public.commitments x where x.user_id=u and x.commitment_type='installment'
      and lower(trim(x.description))=lower(trim(c.description))
      and x.first_charge_at=c.first_charge_at and x.card_id is not distinct from c.card_id
      and x.payment_method is not distinct from c.payment_method and x.installment_total=c.installment_total
      and round(coalesce(x.installment_total_amount,x.amount*x.installment_total),2)=
          round(coalesce(c.installment_total_amount,c.amount*c.installment_total),2)
    ) then raise exception 'Já existe uma compra igual. Se for outra, repita a mensagem terminando com “confirmo nova compra”.'; end if;
    insert into public.commitments(user_id,operation_id,operation_input,commitment_type,transaction_kind,
      description,category,amount,frequency,due_day,installment_total,installment_current,
      installment_total_amount,first_charge_at,next_charge_at,auto_generate,payment_method,card_id)
    values(u,c.operation_id,purchase,'installment',c.transaction_kind,c.description,c.category,c.amount,
      'monthly',c.due_day,c.installment_total,c.installment_current,c.installment_total_amount,
      c.first_charge_at,c.next_charge_at,c.auto_generate,c.payment_method,c.card_id) returning * into c;
  else
    select * into c from public.commitments where id=(expected->>'id')::uuid and user_id=u for update;
    if not found then raise exception 'Compromisso não encontrado.'; end if;
    select id into tx from public.transactions where user_id=u and commitment_id=c.id and period_key=movement->>'period_key';
    if found then
      if c.commitment_type = 'recurring' and c.active and c.next_charge_at is not null
         and (expected->>'next_charge_at')::date = c.next_charge_at
         and (advance->>'next_charge_at') is not null
         and (advance->>'next_charge_at')::date > c.next_charge_at then
        update public.commitments
           set next_charge_at = (advance->>'next_charge_at')::date, updated_at = now()
         where id = c.id and user_id = u;
      end if;
      return jsonb_build_object('id',c.id,'replayed',true,'tx',tx,'current',c.installment_current);
    end if;
    if not (expected ? 'next_charge_at') or (c.commitment_type='installment' and not (expected ? 'installment_current'))
        or not c.active or (c.commitment_type='recurring' and not c.auto_generate)
        or c.next_charge_at is null or not (to_jsonb(c) @> expected) then
      raise exception 'Compromisso alterado ou inativo. Atualize a Agenda.';
    end if;
  end if;

  if c.card_id is not null then
    perform 1 from public.credit_cards where id=c.card_id and user_id=u and active for share;
    if not found then raise exception 'Cartão desativado ou indisponível.'; end if;
  end if;
  due:=c.next_charge_at;
  if movement is null and not skip_old then
    if purchase is null or due <= (now() at time zone 'America/Sao_Paulo')::date then
      raise exception 'A primeira parcela precisa ser registrada.';
    end if;
    return jsonb_build_object('id',c.id,'replayed',false,'current',c.installment_current);
  end if;
  select (activated_at at time zone 'America/Sao_Paulo')::date into cutoff
    from public.cash_balance_settings where user_id=u;
  if skip_old then
    if purchase is not null or c.commitment_type<>'recurring' or cutoff is null or due>=cutoff
       or c.payment_method='credit_card' or (advance->>'next_charge_at') is null
       or (advance->>'next_charge_at')::date<cutoff then
      raise exception 'Conciliação de caixa inválida.';
    end if;
    update public.commitments set next_charge_at=(advance->>'next_charge_at')::date,updated_at=now() where id=c.id;
    return jsonb_build_object('id',c.id,'replayed',false);
  end if;
  if due<cutoff and c.payment_method is distinct from 'credit_card' then
    raise exception 'Movimentação anterior ao acompanhamento de caixa.';
  end if;
  period:=case when c.commitment_type='installment' then 'p'||c.installment_current
     when c.frequency='weekly' then due::text when c.frequency='yearly' then to_char(due,'YYYY')
     else to_char(due,'YYYY-MM') end;
  t:=jsonb_populate_record(null::public.transactions,movement);
  if t.period_key is distinct from period or t.occurred_at is distinct from due or t.amount<=0 then
    raise exception 'Período ou valor divergente.';
  end if;
  charge_cents:=round(c.amount*100);
  if c.commitment_type='installment' then
    total_cents:=round(coalesce(c.installment_total_amount,c.amount*c.installment_total)*100);
    if c.installment_total<2 or total_cents<c.installment_total then raise exception 'Parcelamento inválido.'; end if;
    regular_cents:=round(total_cents/c.installment_total);
    charge_cents:=case
      when regular_cents*(c.installment_total-1)>=total_cents then
        floor(total_cents/c.installment_total)+case when c.installment_current<=mod(total_cents,c.installment_total) then 1 else 0 end
      when c.installment_current=c.installment_total then total_cents-regular_cents*(c.installment_total-1)
      else regular_cents end;
  end if;
  if t.amount*100 is distinct from charge_cents then raise exception 'Valor da parcela divergente.'; end if;
  done:=c.commitment_type='installment' and c.installment_current>=c.installment_total;
  if not done and coalesce((advance->>'next_charge_at')::date,due)<=due then
    raise exception 'Próximo vencimento inválido.';
  end if;
  insert into public.transactions(user_id,kind,amount,category,description,occurred_at,parceled,
    installment_number,installment_total,installment_total_amount,commitment_id,period_key,
    recurrence_label,payment_method,card_id,billing_closing_date,billing_due_date)
  values(u,c.transaction_kind,t.amount,c.category,c.description,due,c.commitment_type='installment',
    c.installment_current,c.installment_total,c.installment_total_amount,c.id,period,t.recurrence_label,
    c.payment_method,c.card_id,t.billing_closing_date,t.billing_due_date) returning id into tx;
  update public.commitments set last_charge_at=due,
     next_charge_at=case when not done then (advance->>'next_charge_at')::date end,
     active=not done,updated_at=now(),
     installment_current=case when not done and commitment_type='installment' then installment_current+1 else installment_current end
  where id=c.id and user_id=u returning * into strict c;
  return jsonb_build_object('id',c.id,'replayed',false,'tx',tx,'current',c.installment_current);
end $$;

-- 5. Fix prepare_daily_reminder_batch:
--    - Filter due window, valid timezone, subscriptions, and unclaimed deliveries BEFORE LIMIT 500
--    - Use timestamp difference instead of time wraparound so 23:59 fires properly
create or replace function public.prepare_daily_reminder_batch(
  p_timestamp text,
  p_nonce uuid,
  p_signature text
)
returns table (
  delivery_id uuid,
  subscription_id uuid,
  endpoint text,
  p256dh text,
  auth text,
  attempt_count integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  parsed_timestamp timestamptz;
  preference record;
  subscription record;
  claim_id uuid;
  claimed_attempt_count integer;
  local_clock timestamp;
begin
  begin
    parsed_timestamp := p_timestamp::timestamptz;
  exception when others then
    raise exception 'scheduler request rejected';
  end;

  perform internal.verify_scheduler_hmac(
    'prepare',
    p_timestamp,
    p_nonce,
    p_signature,
    'v1' || chr(10) || 'prepare' || chr(10) || p_timestamp || chr(10) || p_nonce::text
  );

  for preference in
    select pref.user_id,
           pref.daily_reminder_time,
           pref.timezone,
           (parsed_timestamp at time zone pref.timezone) as local_clock
      from public.notification_preferences as pref
      join pg_timezone_names as tz on tz.name = pref.timezone
     where pref.daily_reminder_enabled = true
       and pref.daily_reminder_time is not null
       and (parsed_timestamp at time zone pref.timezone)
           - ((parsed_timestamp at time zone pref.timezone)::date + pref.daily_reminder_time)
           between interval '0 seconds' and interval '1 minute'
       and exists (
         select 1
           from public.push_subscriptions as available_subscription
          where available_subscription.user_id = pref.user_id
       )
       and not exists (
         select 1
           from public.notification_deliveries as d
          where d.user_id = pref.user_id
            and d.notification_type = 'DAILY_ENTRY_REMINDER'
            and d.local_date = (parsed_timestamp at time zone pref.timezone)::date
            and (
              d.sent_at is not null
              or d.attempt_count >= 2
              or (
                d.status = 'pending'
                and d.last_attempt_at > parsed_timestamp - interval '45 seconds'
              )
            )
       )
     order by pref.user_id
     limit 500
  loop
    local_clock := preference.local_clock;
    claim_id := null;
    claimed_attempt_count := null;
    select claim.id, claim.attempt_count
      into claim_id, claimed_attempt_count
      from public.claim_daily_reminder_delivery(
        preference.user_id,
        'DAILY_ENTRY_REMINDER',
        local_clock::date,
        parsed_timestamp,
        2,
        45
      ) as claim
     limit 1;
    if claim_id is null then
      continue;
    end if;

    for subscription in
      select push_subscription.id,
             push_subscription.endpoint,
             push_subscription.p256dh,
             push_subscription.auth
        from public.push_subscriptions as push_subscription
       where push_subscription.user_id = preference.user_id
       order by push_subscription.id
       limit 50
    loop
      delivery_id := claim_id;
      subscription_id := subscription.id;
      endpoint := subscription.endpoint;
      p256dh := subscription.p256dh;
      auth := subscription.auth;
      attempt_count := claimed_attempt_count;
      return next;
    end loop;
  end loop;
end;
$function$;

alter function public.prepare_daily_reminder_batch(text, uuid, text) owner to postgres;
revoke all on function public.prepare_daily_reminder_batch(text, uuid, text)
  from public, authenticated;
grant execute on function public.prepare_daily_reminder_batch(text, uuid, text) to anon;

-- 6. Make record_card_invoice_payment SECURITY DEFINER and revoke direct writes
--    to card_settlements from authenticated users.
create or replace function public.record_card_invoice_payment(
  p_card_id uuid,
  p_billing_due_date date,
  p_mode text,
  p_requested_amount numeric,
  p_idempotency_key uuid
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

  if v_mode not in ('SPECIFIC_AMOUNT', 'REMAINING') then
    raise exception using errcode = '22023', message = 'Modo de pagamento inválido.';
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
    if v_existing.card_id <> p_card_id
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
    if p_requested_amount is not null then
      raise exception using errcode = '22023', message = 'Pagamento restante não recebe valor do cliente.';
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

  insert into public.card_settlements (user_id, card_id, billing_due_date, amount, idempotency_key)
  values (v_user_id, p_card_id, p_billing_due_date, v_accepted, p_idempotency_key)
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

revoke all on function public.record_card_invoice_payment(uuid, date, text, numeric, uuid) from public, anon;
grant execute on function public.record_card_invoice_payment(uuid, date, text, numeric, uuid) to authenticated;

revoke insert, update, delete on public.card_settlements from authenticated;

commit;
