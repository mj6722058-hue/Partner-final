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
