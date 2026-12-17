-- FAIR DEALS OTP PERSISTENT RATE LIMITER
-- Run once in Supabase SQL Editor before deploying the OTP rate-limit code.
-- Safe to re-run.

create table if not exists public.mobile_auth_rate_limits (
  key_hash text primary key,
  window_started_at timestamptz not null,
  hits integer not null check (hits >= 0),
  updated_at timestamptz not null default now()
);

create index if not exists mobile_auth_rate_limits_updated_idx
  on public.mobile_auth_rate_limits(updated_at);

alter table public.mobile_auth_rate_limits enable row level security;
revoke all on public.mobile_auth_rate_limits from public, anon, authenticated;
grant all on public.mobile_auth_rate_limits to service_role;

create or replace function public.consume_mobile_rate_limit(
  p_key_hash text,
  p_max_hits integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hits integer;
  v_now timestamptz := now();
begin
  if p_key_hash is null or length(p_key_hash) <> 64
     or p_max_hits < 1 or p_max_hits > 1000
     or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Invalid rate limit arguments';
  end if;

  insert into public.mobile_auth_rate_limits(key_hash, window_started_at, hits, updated_at)
  values (p_key_hash, v_now, 1, v_now)
  on conflict (key_hash) do update
    set window_started_at = case
          when public.mobile_auth_rate_limits.window_started_at
               <= v_now - make_interval(secs => p_window_seconds)
          then v_now
          else public.mobile_auth_rate_limits.window_started_at
        end,
        hits = case
          when public.mobile_auth_rate_limits.window_started_at
               <= v_now - make_interval(secs => p_window_seconds)
          then 1
          else public.mobile_auth_rate_limits.hits + 1
        end,
        updated_at = v_now
  returning hits into v_hits;

  return v_hits <= p_max_hits;
end;
$$;

revoke all on function public.consume_mobile_rate_limit(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_mobile_rate_limit(text, integer, integer)
  to service_role;

-- Optional maintenance: run periodically to remove expired limiter keys.
-- delete from public.mobile_auth_rate_limits where updated_at < now() - interval '2 days';
