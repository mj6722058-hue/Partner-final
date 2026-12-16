-- FAIR DEALS MOBILE FEATURES: GPS + DRIVER RATINGS
-- Run this ONE time in Supabase SQL Editor AFTER lib/fair-deals-mobile-setup.sql.
-- This does not recreate or alter the existing Partner website rides table.

-- Fair Deals live GPS setup
-- Run once in Supabase SQL Editor AFTER lib/fair-deals-mobile-setup.sql.

create table if not exists public.mobile_driver_locations (
  driver_id uuid primary key references public.drivers(id) on delete cascade,
  ride_id uuid not null references public.mobile_rides(id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  heading double precision,
  speed double precision,
  updated_at timestamptz not null default now()
);

create index if not exists mobile_driver_locations_ride_idx
  on public.mobile_driver_locations(ride_id, updated_at desc);

alter table public.mobile_driver_locations enable row level security;
revoke all on public.mobile_driver_locations from anon, authenticated;
grant all on public.mobile_driver_locations to service_role;


-- Fair Deals passenger ratings
-- Run once in Supabase SQL Editor after lib/fair-deals-mobile-setup.sql
-- and the existing drivers.sql setup.

alter table public.driver_comments
  add column if not exists ride_id uuid references public.mobile_rides(id) on delete set null;

create unique index if not exists driver_comments_one_rating_per_ride_idx
  on public.driver_comments(ride_id) where ride_id is not null;

create or replace function public.rate_mobile_ride(
  p_ride_id uuid,
  p_passenger_id uuid,
  p_rating integer,
  p_comment text,
  p_passenger_name text
)
returns table(driver_rating numeric, driver_rating_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_driver_id uuid;
begin
  if p_rating < 1 or p_rating > 5 then
    raise exception 'Rating must be between 1 and 5';
  end if;

  select driver_id into v_driver_id
    from public.mobile_rides
   where id = p_ride_id
     and passenger_id = p_passenger_id
     and status = 'completed'
   for update;

  if v_driver_id is null then
    raise exception 'Completed ride not found or driver is missing';
  end if;

  if exists (select 1 from public.driver_comments where ride_id = p_ride_id) then
    raise exception 'This ride has already been rated';
  end if;

  insert into public.driver_comments (
    ride_id, driver_id, passenger_id, passenger_name, rating, comment
  )
  values (
    p_ride_id, v_driver_id, p_passenger_id,
    left(coalesce(p_passenger_name, 'Passenger'), 120),
    p_rating, nullif(left(coalesce(p_comment, ''), 1000), '')
  );

  update public.drivers d
     set rating = stats.avg_rating,
         rating_count = stats.total_ratings
    from (
      select round(avg(rating)::numeric, 1) as avg_rating, count(*)::integer as total_ratings
        from public.driver_comments
       where driver_id = v_driver_id and rating is not null
    ) stats
   where d.id = v_driver_id;

  return query
    select d.rating, d.rating_count from public.drivers d where d.id = v_driver_id;
end;
$$;

revoke all on function public.rate_mobile_ride(uuid, uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.rate_mobile_ride(uuid, uuid, integer, text, text) to service_role;

