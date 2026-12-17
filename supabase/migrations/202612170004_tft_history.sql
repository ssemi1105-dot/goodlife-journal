-- One private Riot account per Goodlife owner. The Riot API key lives only
-- in the Edge Function environment. No raw match payload or opponent data.
begin;

create table if not exists public.tft_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  game_name text not null check (char_length(game_name) between 1 and 32
    and btrim(game_name) = game_name and game_name !~ '[#[:cntrl:]]'),
  tag_line text not null check (char_length(tag_line) between 1 and 16
    and btrim(tag_line) = tag_line and tag_line !~ '[#[:cntrl:]]'),
  puuid text unique check (char_length(puuid) between 1 and 128 and puuid ~ '^[A-Za-z0-9_-]+$'),
  calendar_enabled boolean not null default false,
  last_synced_at timestamptz,
  next_start integer check (next_start >= 0),
  updated_at timestamptz not null default now(),
  sync_started_at timestamptz
);

create table if not exists public.tft_matches (
  user_id uuid not null references public.tft_profiles(user_id) on delete cascade,
  match_id text not null check (match_id ~ '^KR_[0-9]{1,20}$'),
  played_at timestamptz not null check (isfinite(played_at)),
  queue_id integer not null check (queue_id in (1090, 1100)),
  placement integer not null check (placement between 1 and 8),
  created_at timestamptz not null default now(),
  primary key (user_id, match_id)
);
create index if not exists tft_matches_owner_played_idx
  on public.tft_matches (user_id, played_at desc, match_id desc);

-- All owners share one server-side API quota. Reapplying this migration must
-- preserve an active cooldown, including a Retry-After supplied by Riot.
create table if not exists public.tft_sync_gate (
  id integer primary key check (id = 1),
  available_at timestamptz not null default now()
);
insert into public.tft_sync_gate (id) values (1) on conflict (id) do nothing;

alter table public.tft_profiles enable row level security;
alter table public.tft_matches enable row level security;
alter table public.tft_sync_gate enable row level security;
drop policy if exists tft_profiles_deny_clients on public.tft_profiles;
create policy tft_profiles_deny_clients on public.tft_profiles
  as restrictive for all to anon, authenticated using (false) with check (false);
drop policy if exists tft_matches_deny_clients on public.tft_matches;
create policy tft_matches_deny_clients on public.tft_matches
  as restrictive for all to anon, authenticated using (false) with check (false);
drop policy if exists tft_sync_gate_deny_clients on public.tft_sync_gate;
create policy tft_sync_gate_deny_clients on public.tft_sync_gate
  as restrictive for all to anon, authenticated using (false) with check (false);

-- A stable synthetic record ID lets the Google journal sync update or
-- withdraw a day without ever adding it to the user's editable records.
-- Date arithmetic keeps IDs independent of the connection's DateStyle.
create or replace view public.tft_calendar_days with (security_invoker = true) as
  select md5('goodlife:tft:' || user_id::text || ':' || (occurred_on - date '2000-01-01')::text)::uuid as id,
         user_id, '__tft_day'::text as category_id, occurred_on, '롤체'::text as title,
         jsonb_build_object('games', count(*),
                            'top4', count(*) filter (where placement <= 4),
                            'wins', count(*) filter (where placement = 1)) as data,
         min(created_at) as created_at, greatest(max(created_at), max(updated_at)) as updated_at
    from (
      select m.user_id, (m.played_at at time zone 'Asia/Seoul')::date as occurred_on,
             m.placement, m.created_at, p.updated_at
      from public.tft_matches m join public.tft_profiles p on p.user_id = m.user_id
      where p.calendar_enabled
    ) as enabled
   group by user_id, occurred_on;

revoke all on table public.tft_profiles, public.tft_matches, public.tft_sync_gate, public.tft_calendar_days
  from public, anon, authenticated, service_role;
revoke all (user_id, game_name, tag_line, puuid, calendar_enabled, last_synced_at, next_start, updated_at, sync_started_at)
  on public.tft_profiles from public, anon, authenticated, service_role;
revoke all (user_id, match_id, played_at, queue_id, placement, created_at)
  on public.tft_matches from public, anon, authenticated, service_role;
revoke all (id, available_at) on public.tft_sync_gate from public, anon, authenticated, service_role;
revoke all (id, user_id, category_id, occurred_on, title, data, created_at, updated_at)
  on public.tft_calendar_days from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.tft_profiles to service_role;
grant select, insert on public.tft_matches to service_role;
grant select, update (available_at) on public.tft_sync_gate to service_role;
grant select on public.tft_calendar_days to service_role;

-- The lease and identity must still match after the network round trip.
-- The checkpoint and this owner's whole batch either commit together or roll back.
create or replace function public.finish_tft_sync(
  p_user_id uuid, p_sync_started_at timestamptz, p_puuid text, p_next_start integer, p_matches jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if p_puuid is null or jsonb_typeof(p_matches) is distinct from 'array' then return false; end if;

  update public.tft_profiles set
    puuid = p_puuid, next_start = p_next_start, sync_started_at = null,
    last_synced_at = now(), updated_at = now()
  where user_id = p_user_id and sync_started_at = p_sync_started_at
    and (puuid is null or puuid = p_puuid);
  if not found then return false; end if;

  insert into public.tft_matches (user_id, match_id, played_at, queue_id, placement)
    select p_user_id, m.match_id, m.played_at, m.queue_id, m.placement
    from jsonb_to_recordset(p_matches) as m(
      match_id text, played_at timestamptz, queue_id integer, placement integer
    )
    on conflict (user_id, match_id) do nothing;
  return true;
end
$$;
revoke all on function public.finish_tft_sync(uuid,timestamptz,text,integer,jsonb) from public, anon, authenticated;
grant execute on function public.finish_tft_sync(uuid,timestamptz,text,integer,jsonb) to service_role;

commit;
