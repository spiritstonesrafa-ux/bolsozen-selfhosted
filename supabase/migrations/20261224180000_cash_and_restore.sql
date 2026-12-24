begin;

create index if not exists transactions_cash_user_created_idx on public.transactions(user_id, created_at);
create function public.cash_balance_totals() returns jsonb
language sql stable security invoker set search_path='' as $$
  with settings as (
    select * from public.cash_balance_settings where user_id=(select auth.uid())
  ), totals as (
    select s.opening_balance,
      coalesce((select sum(case when kind='income' then amount
        when payment_method='credit_card' then 0 else -amount end)
        from public.transactions where user_id=s.user_id and created_at>=s.activated_at
          and occurred_at <= (now() at time zone 'America/Sao_Paulo')::date),0) movements,
      coalesce((select -sum(amount) from public.card_settlements
        where user_id=s.user_id and paid_at>=s.activated_at),0) payments
    from settings s
  )
  select coalesce((select jsonb_build_object('status','READY','openingBalance',opening_balance,
    'transactionCashDelta',movements,'settlementCashDelta',payments,
    'balance',opening_balance+movements+payments) from totals),
    '{"status":"NOT_CONFIGURED"}'::jsonb)
$$;
revoke all on function public.cash_balance_totals() from public,anon;
grant execute on function public.cash_balance_totals() to authenticated;

-- Only restore rows owned by the caller. Existing identities win, including
-- preferences and the cash cutover. A changed snapshot requires a new preview.
create function public.restore_financial_backup(p_backup jsonb, p_revision text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  u uuid := auth.uid();
  t text;
  payload jsonb;
  token text;
  counts jsonb := '{}';
  total int;
  distinct_ids int;
  owned int;
  existing int;
  inserted int;
  additions int := 0;
  skipped int := 0;
  apply_changes boolean := p_revision is not null;
  completed_goals uuid[];
  cycle record;
  cycles_available boolean;
begin
  if u is null or jsonb_typeof(p_backup) is distinct from 'object'
    or (p_backup ? 'owner_id' and (p_backup->>'owner_id')::uuid is distinct from u)
    or (p_backup ? 'version' and p_backup->>'version' is distinct from '1')
    or jsonb_typeof(p_backup->'counts') is distinct from 'object'
    or not (p_backup ?& array['exported_at','profile','cash_balance_settings','notification_preferences'])
  then raise exception 'Backup inválido ou de outra conta.'; end if;

  if apply_changes then
    insert into public.finance_revisions(owner_id,revision) values(u,0) on conflict do nothing;
    perform 1 from public.finance_revisions where owner_id=u for update;
  end if;
  token := public.finance_revision() || ':' || md5(p_backup::text);
  if apply_changes and token<>p_revision then
    raise exception 'Os dados mudaram. Revise o backup novamente.';
  end if;

  -- Identifiers are constants, never values supplied in the JSON.
  foreach t in array array['credit_cards','goals','card_budgets','category_budgets',
                            'commitments','transactions','card_settlements']
  loop
    payload := p_backup->t;
    if jsonb_typeof(payload) is distinct from 'array' then raise exception 'Coleção ausente.'; end if;
    execute format('select count(*),count(distinct r.id),count(*) filter(where r.user_id=$2),count(old.id)
      from jsonb_populate_recordset(null::public.%I,$1) r
      left join public.%I old on old.id=r.id and old.user_id=$2',t,t)
      into total,distinct_ids,owned,existing using payload,u;
    if total is distinct from (p_backup->'counts'->>t)::int or total<>distinct_ids or total<>owned
      then raise exception 'Backup incompleto, duplicado ou de outra conta.'; end if;
    counts := counts || jsonb_build_object(t,total-existing);
    additions := additions+total-existing;
    skipped := skipped+existing;
    if not apply_changes or total=existing then continue; end if;

    -- A simultaneous payment can hold a cycle while waiting for our revision.
    -- Fail fast instead of taking those two locks in the opposite order.
    if t in ('transactions','card_settlements') then
      execute format('select coalesce(bool_and(pg_try_advisory_xact_lock(
        hashtextextended(''card-settlement-target:''||$2::uuid::text||'':''||x.card_id::text||'':''||x.billing_due_date::text,0))),true)
        from (select distinct r.card_id,r.billing_due_date
          from jsonb_populate_recordset(null::public.%I,$1) r
          where r.card_id is not null and r.billing_due_date is not null
          and not exists(select from public.%I old where old.user_id=$2 and old.id=r.id)) x',t,t)
        into cycles_available using payload,u;
      if not cycles_available then raise exception 'Os dados mudaram. Revise o backup novamente.'; end if;
    end if;
    if t='goals' then
      select array_agg(r.id) into completed_goals from jsonb_populate_recordset(null::public.goals,payload) r
        where r.completed and not exists(select from public.goals g where g.user_id=u and g.id=r.id);
    elsif t='transactions' then
      if exists(select from jsonb_populate_recordset(null::public.transactions,payload) r
        where r.commitment_id is not null and not exists(
          select from public.commitments c where c.id=r.commitment_id and c.user_id=u))
        then raise exception 'Vínculo com compromisso inválido.'; end if;
      -- Old edit confirmations must never apply to a restored row.
      select jsonb_agg(value || jsonb_build_object('row_version',gen_random_uuid()))
        into payload from jsonb_array_elements(payload);
    elsif t='card_settlements' then
      for cycle in select r.card_id,r.billing_due_date,sum(r.amount) amount
        from jsonb_populate_recordset(null::public.card_settlements,payload) r
        where not exists(select from public.card_settlements s where s.id=r.id and s.user_id=u)
        group by 1,2 order by 1,2
      loop
        if cycle.amount + (select coalesce(sum(amount),0) from public.card_settlements
             where user_id=u and card_id=cycle.card_id and billing_due_date=cycle.billing_due_date)
          > (select coalesce(sum(amount),0) from public.transactions where user_id=u
             and card_id=cycle.card_id and billing_due_date=cycle.billing_due_date
             and kind='expense' and payment_method='credit_card')
          then raise exception 'Pagamentos excedem o valor da fatura.'; end if;
      end loop;
    end if;
    execute format('insert into public.%I select r.* from jsonb_populate_recordset(null::public.%I,$1) r
      where r.user_id=$2 and not exists(select from public.%I old where old.user_id=$2 and old.id=r.id)',t,t,t)
      using payload,u;
    get diagnostics inserted = row_count;
    if inserted<>total-existing then raise exception 'Os dados mudaram.'; end if;
    if t='goals' then
      update public.goals set completed=true where user_id=u and id=any(completed_goals) and not completed;
    end if;
  end loop;

  if not (p_backup ? 'owner_id') and additions+skipped=0 then
    raise exception 'O backup antigo não identifica a conta.';
  end if;
  foreach t in array array['profiles','cash_balance_settings','notification_preferences']
  loop
    payload := p_backup->(case when t='profiles' then 'profile' else t end);
    if payload='null'::jsonb then counts:=counts||jsonb_build_object(t,0); continue; end if;
    if jsonb_typeof(payload)<>'object' then raise exception 'Preferências inválidas.'; end if;
    execute format('select count(*) from public.%I where %I=$1',t,case when t='profiles' then 'id' else 'user_id' end)
      into existing using u;
    counts:=counts||jsonb_build_object(t,1-existing);
    skipped:=skipped+existing;
    additions:=additions+1-existing;
    if not apply_changes or existing>0 then continue; end if;
    if t='profiles' then
      insert into public.profiles(id,display_name,theme) values(u,payload->>'display_name',payload->>'theme');
    elsif t='cash_balance_settings' then
      insert into public.cash_balance_settings(user_id,opening_balance,activated_at,created_at,updated_at)
        select u,opening_balance,activated_at,created_at,updated_at
        from jsonb_populate_record(null::public.cash_balance_settings,payload);
    else
      insert into public.notification_preferences(user_id,daily_reminder_enabled,daily_reminder_time,timezone,created_at,updated_at)
        select u,daily_reminder_enabled,daily_reminder_time,timezone,created_at,updated_at
        from jsonb_populate_record(null::public.notification_preferences,payload);
    end if;
  end loop;
  if not apply_changes and token<>public.finance_revision()||':'||md5(p_backup::text)
    then raise exception 'Os dados mudaram.'; end if;
  return jsonb_build_object('revision',token,'added',additions,'skipped',skipped,'counts',counts,'applied',apply_changes);
end $$;

revoke all on function public.restore_financial_backup(jsonb,text) from public,anon;
grant execute on function public.restore_financial_backup(jsonb,text) to authenticated;

commit;
