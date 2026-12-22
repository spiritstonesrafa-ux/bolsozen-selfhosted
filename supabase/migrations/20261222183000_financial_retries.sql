begin;

-- A revision belongs to one account. It changes in the same transaction as the data.
create table public.finance_revisions (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null
);
alter table public.finance_revisions enable row level security;
revoke all on public.finance_revisions from public,anon,authenticated;

create function public.touch_finance_revision() returns trigger
language plpgsql security definer set search_path = '' as $$
declare owner uuid;
begin
  owner := (coalesce(to_jsonb(new),to_jsonb(old))->>tg_argv[0])::uuid;
  if tg_op='UPDATE' and (to_jsonb(old)->>tg_argv[0])::uuid is distinct from owner then
    raise exception 'Não é permitido transferir a titularidade do registro.';
  end if;
  insert into public.finance_revisions(owner_id,revision)
    select owner,1 where exists(select from auth.users where id=owner)
    on conflict(owner_id) do update set revision=public.finance_revisions.revision+1;
  return null;
end $$;
revoke all on function public.touch_finance_revision() from public,anon,authenticated;
do $$
declare t text;
begin
  foreach t in array array['transactions','goals','profiles','commitments','credit_cards',
    'card_budgets','category_budgets','card_settlements','cash_balance_settings','notification_preferences']
  loop
    execute format('create trigger touch_finance_revision after insert or update or delete on public.%I
      for each row execute function public.touch_finance_revision(%L)',t,case when t='profiles' then 'id' else 'user_id' end);
  end loop;
end $$;
create function public.finance_revision() returns text
language sql stable security definer set search_path='' as $$
  select coalesce((select revision from public.finance_revisions where owner_id=auth.uid()),0)::text
$$;

-- Keep the original command even when the commitment advances or changes card.
alter table public.commitments add column operation_input jsonb;
create function public.apply_commitment_event(p_request jsonb) returns jsonb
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
    -- Serialize duplicate detection even for different operation IDs on two connections.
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
    if found then return jsonb_build_object('id',c.id,'replayed',true,'tx',tx,'current',c.installment_current); end if;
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
       or c.payment_method='credit_card' or (advance->>'next_charge_at')::date<cutoff then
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
  -- Recheck the monetary value against the locked source before inserting.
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
revoke all on function public.finance_revision(),public.apply_commitment_event(jsonb) from public,anon;
grant execute on function public.finance_revision(),public.apply_commitment_event(jsonb) to authenticated;
commit;
