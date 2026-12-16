-- FAIR DEALS MOBILE APP DATABASE SETUP
-- Run this ONE time in Supabase SQL Editor.
-- Requires the existing Partner-final public.drivers and public.passengers tables.
-- Safe to re-run: uses IF NOT EXISTS / DROP CONSTRAINT IF EXISTS.

-- Fair Deals driver vehicle details
-- Run once in Supabase SQL Editor after the existing drivers.sql schema.
alter table public.drivers
  add column if not exists vehicle_type text,
  add column if not exists vehicle_year integer,
  add column if not exists vehicle_color text,
  add column if not exists vehicle_plate text;

alter table public.drivers
  drop constraint if exists drivers_vehicle_year_check;
alter table public.drivers
  add constraint drivers_vehicle_year_check
  check (vehicle_year is null or vehicle_year between 1960 and 2100);

create index if not exists drivers_vehicle_plate_idx
  on public.drivers (vehicle_plate)
  where vehicle_plate is not null;


-- Fair Deals shared ride engine
-- Run once in Supabase SQL Editor after drivers.sql, passengers.sql and moderation.sql.

create table if not exists public.mobile_rides (
  id uuid primary key default gen_random_uuid(),
  passenger_id uuid not null references public.passengers(id) on delete restrict,
  driver_id uuid references public.drivers(id) on delete set null,
  pickup_label text not null,
  pickup_lat double precision,
  pickup_lng double precision,
  dropoff_label text not null,
  dropoff_lat double precision,
  dropoff_lng double precision,
  vehicle_type text not null,
  fare numeric(12,2) not null check (fare >= 50 and fare <= 1000000),
  comment text,
  status text not null default 'requested'
    check (status in ('requested','accepted','arrived','started','completed','cancelled')),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  arrived_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists rides_status_created_idx on public.mobile_rides(status, created_at desc);
create index if not exists rides_passenger_created_idx on public.mobile_rides(passenger_id, created_at desc);
create index if not exists rides_driver_created_idx on public.mobile_rides(driver_id, created_at desc);

alter table public.mobile_rides enable row level security;
revoke all on public.mobile_rides from anon, authenticated;
grant all on public.mobile_rides to service_role;

-- Atomic claim: only one active driver can accept a requested ride.
create or replace function public.accept_mobile_ride(p_ride_id uuid, p_driver_id uuid)
returns setof public.mobile_rides
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.drivers
    where id = p_driver_id and status = 'active'
  ) then
    raise exception 'Driver account is not active';
  end if;

  return query
  update public.mobile_rides
     set driver_id = p_driver_id,
         status = 'accepted',
         accepted_at = now(),
         updated_at = now()
   where id = p_ride_id
     and status = 'requested'
     and driver_id is null
  returning *;
end;
$$;

revoke all on function public.accept_mobile_ride(uuid, uuid) from public, anon, authenticated;
grant execute on function public.accept_mobile_ride(uuid, uuid) to service_role;


-- Private, short-lived driver GPS. Location is only shared for an assigned active ride.
create table if not exists public.mobile_driver_locations (
  driver_id uuid primary key references public.drivers(id) on delete cascade,
  ride_id uuid not null references public.mobile_rides(id) on delete cascade,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  heading double precision,
  speed double precision,
  updated_at timestamptz not null default now()
);
create index if not exists mobile_driver_locations_ride_idx on public.mobile_driver_locations(ride_id, updated_at desc);
alter table public.mobile_driver_locations enable row level security;
revoke all on public.mobile_driver_locations from anon, authenticated;
grant all on public.mobile_driver_locations to service_role;


-- Fair Deals registration prerequisites (safe to re-run).
-- Includes the former lib/fair-deals-registration.sql migration so one setup
-- script prepares the existing account tables and private document storage.
alter table public.drivers
  drop constraint if exists drivers_status_check;
alter table public.drivers
  add constraint drivers_status_check
  check (status in ('pending', 'active', 'blocked'));

alter table public.passengers
  drop constraint if exists passengers_status_check;
alter table public.passengers
  add constraint passengers_status_check
  check (status in ('pending', 'active', 'blocked'));

alter table public.drivers
  drop constraint if exists drivers_gender_check;
alter table public.drivers
  add constraint drivers_gender_check check (gender in ('male','female','other'));

alter table public.passengers
  drop constraint if exists passengers_gender_check;
alter table public.passengers
  add constraint passengers_gender_check check (gender in ('male','female','other'));

alter table public.drivers
  add column if not exists car_front_url text,
  add column if not exists car_back_url text;

-- The bucket must remain private; the server issues short-lived signed URLs.
insert into storage.buckets (id, name, public)
values ('driver-media', 'driver-media', false)
on conflict (id) do update set public = false;
