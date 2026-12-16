-- Fair Deals mobile registration support
-- Run once in Supabase SQL Editor before deploying the registration API.
-- Existing accounts keep their current status. New mobile signups become 'active' immediately after successful OTP verification.
-- Admin-created accounts continue to use the existing 'active' default.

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

-- Fair Deals driver vehicle details (safe if the earlier vehicle migration was already run).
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


-- Registration API compatibility: accept all signup gender choices.
alter table public.drivers drop constraint if exists drivers_gender_check;
alter table public.drivers
  add constraint drivers_gender_check check (gender in ('male','female','other'));

alter table public.passengers drop constraint if exists passengers_gender_check;
alter table public.passengers
  add constraint passengers_gender_check check (gender in ('male','female','other'));

-- Private driver document slots used by Fair Deals registration.
alter table public.drivers
  add column if not exists car_front_url text,
  add column if not exists car_back_url text;

-- Ensure the private media bucket exists (never public).
insert into storage.buckets (id, name, public)
values ('driver-media', 'driver-media', false)
on conflict (id) do update set public = false;
