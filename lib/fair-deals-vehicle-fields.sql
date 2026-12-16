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
