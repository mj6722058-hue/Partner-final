-- Fair Deals automatic driver commission
-- Run once in Supabase SQL Editor after lib/fair-deals-mobile-features.sql.

create table if not exists public.fair_deals_commission_settings (
  id integer primary key check (id = 1),
  commission_percent numeric(5,2) not null default 0
    check (commission_percent >= 0 and commission_percent <= 100),
  updated_at timestamptz not null default now()
);

insert into public.fair_deals_commission_settings (id, commission_percent)
values (1, 0)
on conflict (id) do nothing;

alter table public.fair_deals_commission_settings enable row level security;
revoke all on public.fair_deals_commission_settings from anon, authenticated;
grant all on public.fair_deals_commission_settings to service_role;

-- Finish the ride and deduct the current commission in one database transaction.
-- A completed ride can only be processed once because the status transition is conditional.
create or replace function public.complete_mobile_ride_with_commission(
  p_ride_id uuid,
  p_driver_id uuid
)
returns table (
  ride jsonb,
  commission_percent numeric,
  commission_amount numeric,
  driver_balance numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ride public.mobile_rides%rowtype;
  v_percent numeric(5,2);
  v_amount numeric(12,2);
  v_balance numeric;
begin
  select commission_percent into v_percent
    from public.fair_deals_commission_settings
   where id = 1
   for share;

  if v_percent is null then
    v_percent := 0;
  end if;

  update public.mobile_rides
     set status = 'completed',
         completed_at = now(),
         updated_at = now()
   where id = p_ride_id
     and driver_id = p_driver_id
     and status = 'started'
  returning * into v_ride;

  if not found then
    return;
  end if;

  v_amount := round((v_ride.fare * v_percent / 100)::numeric, 2);

  if v_amount > 0 then
    update public.drivers
       set balance = coalesce(balance, 0) - v_amount
     where id = p_driver_id
     returning balance into v_balance;

    if not found then
      raise exception 'Driver account not found';
    end if;

    insert into public.driver_transactions (
      driver_id, ride_detail, percent, amount, type
    ) values (
      p_driver_id,
      'Ride commission · ' || left(p_ride_id::text, 8),
      v_percent,
      v_amount,
      'debit'
    );
  else
    select coalesce(balance, 0) into v_balance
      from public.drivers where id = p_driver_id;
    if not found then
      raise exception 'Driver account not found';
    end if;
  end if;

  delete from public.mobile_driver_locations
   where driver_id = p_driver_id and ride_id = p_ride_id;

  return query select to_jsonb(v_ride), v_percent, v_amount, v_balance;
end;
$$;

revoke all on function public.complete_mobile_ride_with_commission(uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_mobile_ride_with_commission(uuid, uuid) to service_role;
