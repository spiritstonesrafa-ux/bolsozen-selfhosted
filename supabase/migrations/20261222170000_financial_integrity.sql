begin;

-- All reads run under the caller's RLS policies. The page and totals use one snapshot.
create function public.financial_history_page(
  p_start date, p_end date, p_search text, p_kind text, p_category text, p_offset int
) returns jsonb language sql stable security invoker set search_path = '' as $$
  with movements as (
    select t.id, t.occurred_at::timestamp at time zone 'America/Sao_Paulo' as moment,
      t.created_at, case when t.kind='income' then t.amount else -t.amount end as delta,
      jsonb_build_object('historyType','transaction') || to_jsonb(t) as item
    from public.transactions t
    where t.user_id=(select auth.uid()) and t.occurred_at>=p_start and t.occurred_at<p_end
      and (p_kind='all' or t.kind=p_kind) and (p_category='' or t.category=p_category)
      and strpos(lower(concat_ws(' ',t.description,t.category)),lower(p_search))>0
    union all
    select s.id, s.paid_at, s.created_at, 0,
      jsonb_build_object('historyType','card_settlement','id',s.id,'kind','settlement',
        'amount',s.amount,'card_id',s.card_id,'card_name',c.name,
        'billing_due_date',s.billing_due_date,'paid_at',s.paid_at,
        'payment_date',(s.paid_at at time zone 'America/Sao_Paulo')::date,
        'description','Pagamento da fatura '||c.name,'category','Pagamento de fatura')
    from public.card_settlements s
    join public.credit_cards c on c.id=s.card_id and c.user_id=s.user_id
    where s.user_id=(select auth.uid())
      and s.paid_at>=p_start::timestamp at time zone 'America/Sao_Paulo'
      and s.paid_at<p_end::timestamp at time zone 'America/Sao_Paulo'
      and p_kind in ('all','expense') and p_category in ('','Pagamento de fatura')
      and strpos(lower('Pagamento da fatura '||c.name||' Pagamento de fatura '||c.name),lower(p_search))>0
  ), page as (
    select * from movements order by moment desc,created_at desc,id desc,item->>'historyType'
    limit 200 offset greatest(0,p_offset)
  )
  select jsonb_build_object('count',count(*),'total',coalesce(sum(delta),0),
    'items',coalesce((select jsonb_agg(item order by moment desc,created_at desc,id desc,item->>'historyType') from page),'[]'::jsonb))
  from movements
$$;

-- Aggregate separately so multiple payments never multiply the purchases.
create function public.invoice_balances() returns jsonb
language sql stable security invoker set search_path = '' as $$
  with purchases as (
    select card_id,billing_due_date,sum(amount) gross,count(*) quantity
    from public.transactions where user_id=(select auth.uid()) and kind='expense'
      and payment_method='credit_card' and billing_due_date is not null
    group by card_id,billing_due_date
  ), payments as (
    select card_id,billing_due_date,sum(amount) paid from public.card_settlements
    where user_id=(select auth.uid()) group by card_id,billing_due_date
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'card_id',c.id,'name',c.name,'active',c.active,'due',b.billing_due_date,
    'gross',coalesce(b.gross,0),'paid',coalesce(b.paid,0),'quantity',coalesce(b.quantity,0)
  ) order by b.billing_due_date,c.name,c.id),'[]'::jsonb)
  from (purchases full join payments using (card_id,billing_due_date)) b
  join public.credit_cards c on c.id=b.card_id and c.user_id=(select auth.uid())
$$;

-- Use the same lock as record_card_invoice_payment, in deterministic order.
create function public.guard_paid_cycle() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare target record;
begin
  if (old.card_id,old.billing_due_date) is not distinct from (new.card_id,new.billing_due_date)
    then return new; end if;
  for target in
    select distinct * from (values (old.card_id,old.billing_due_date),(new.card_id,new.billing_due_date)) as t(card,due)
    where due is not null and card is not null order by card,due
  loop
    perform pg_advisory_xact_lock(hashtextextended(
      'card-settlement-target:'||old.user_id::text||':'||target.card::text||':'||target.due::text,0));
    if exists(select from public.card_settlements where user_id=old.user_id
      and card_id=target.card and billing_due_date=target.due) then
      raise exception 'Não é possível transferir a compra entre faturas com pagamento registrado.';
    end if;
  end loop;
  return new;
end $$;
create trigger guard_paid_cycle before update of card_id,billing_due_date on public.transactions
for each row execute function public.guard_paid_cycle();

-- Keep the future charges in sync only after the transaction passed
-- all validations, including the paid-cycle guard. Both writes roll back together.
create function public.sync_commitment_payment() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  update public.commitments set payment_method=new.payment_method,card_id=new.card_id
  where id=new.commitment_id and user_id=new.user_id;
  return new;
end $$;
create trigger sync_commitment_payment after update of payment_method,card_id on public.transactions
for each row when (new.commitment_id is not null and
  (old.payment_method is distinct from new.payment_method or old.card_id is distinct from new.card_id))
execute function public.sync_commitment_payment();

alter table public.commitments add column operation_id text check (length(operation_id) between 1 and 200);
create unique index commitments_user_operation on public.commitments(user_id,operation_id) where operation_id is not null;

create function public.recompute_goal_completion() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op='INSERT' or new.saved_amount<>old.saved_amount or new.target_amount<>old.target_amount then
    new.completed := new.saved_amount>=new.target_amount;
  end if;
  return new;
end $$;
create trigger recompute_goal_completion before insert or update of saved_amount,target_amount
on public.goals for each row execute function public.recompute_goal_completion();

-- Correct missed completions, preserving earlier manual completions.
update public.goals set completed=true where saved_amount>=target_amount and not completed;

create table public.goal_operations (
  user_id uuid not null references auth.users on delete cascade,
  operation_id text not null check (length(operation_id) between 1 and 200),
  goal_id uuid not null references public.goals on delete cascade,
  delta numeric(12,2) not null,
  primary key(user_id,operation_id)
);
create index goal_operations_goal_idx on public.goal_operations(goal_id);
alter table public.goal_operations enable row level security;
revoke all on public.goal_operations from public, anon, authenticated;

-- The private receipt ledger cannot be forged or erased through PostgREST.
create function public.adjust_goal_balance(p_goal uuid,p_delta numeric,p_operation text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  goal public.goals%rowtype;
  prior public.goal_operations%rowtype;
begin
  if owner_id is null then raise exception 'Autenticação necessária'; end if;
  if p_delta is null or p_delta=0 or abs(p_delta)>9999999999.99 or round(p_delta,2)<>p_delta
    or p_operation is null or length(trim(p_operation)) not between 1 and 200 then
    raise exception 'Operação inválida';
  end if;
  select * into goal from public.goals where id=p_goal and user_id=owner_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  select * into prior from public.goal_operations where user_id=owner_id and operation_id=p_operation;
  if found then
    if prior.goal_id<>p_goal or prior.delta<>p_delta then raise exception 'Operação reutilizada com dados diferentes'; end if;
    return jsonb_build_object('status','ok','goal',to_jsonb(goal),'replayed',true);
  end if;
  if goal.saved_amount+p_delta<0 then
    return jsonb_build_object('status','insufficient','savedAmount',goal.saved_amount);
  end if;
  insert into public.goal_operations(user_id,operation_id,goal_id,delta) values(owner_id,p_operation,p_goal,p_delta);
  update public.goals set saved_amount=saved_amount+p_delta
    where id=p_goal and user_id=owner_id returning * into strict goal;
  return jsonb_build_object('status','ok','goal',to_jsonb(goal),'replayed',false);
end $$;

revoke all on function public.adjust_goal_balance(uuid,numeric,text),
 public.financial_history_page(date,date,text,text,text,int), public.invoice_balances() from public,anon;
grant execute on function public.adjust_goal_balance(uuid,numeric,text),
 public.financial_history_page(date,date,text,text,text,int), public.invoice_balances() to authenticated;
commit;
