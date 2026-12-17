-- Apply after 202612170001. Existing grants are deliberately dormant until
-- the owner starts sync. The lease shares the connection's revision with OAuth.
begin;

alter table public.google_calendar_connections
  add column if not exists sync_enabled boolean not null default false,
  add column if not exists sync_last_at timestamptz,
  add column if not exists sync_until timestamptz;

-- Keep only a per-owner digest of the Google subject and the secondary
-- calendar ID after disconnect so reauthorizing will not duplicate events.
create table if not exists public.google_calendar_targets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  account_hash text not null check (account_hash ~ '^[a-f0-9]{64}$'),
  calendar_id text not null unique check (lower(calendar_id) <> 'primary' and btrim(calendar_id) <> ''),
  unique (user_id, account_hash),
  unique (user_id, id)
);

-- No FK to records: a permanent local deletion still needs to be propagated.
-- Never use an event's editable extended properties to address a local row.
create table if not exists public.google_calendar_links (
  user_id uuid not null,
  target_id uuid not null,
  record_id uuid not null,
  google_id text not null check (length(google_id) between 1 and 1024),
  retired_ids text[] not null default '{}',
  kind text not null check (kind in ('event','journal')),
  source text not null check (source in ('goodlife','google')),
  state text not null check (state in ('sending','receiving','live','hidden','deleting','deleted')),
  base_hash text check (base_hash ~ '^[a-f0-9]{64}$'),
  primary key (user_id, target_id, record_id),
  unique (user_id, target_id, google_id),
  foreign key (user_id, target_id) references public.google_calendar_targets(user_id, id) on delete cascade,
  check ((state = 'deleted') = (base_hash is null)),
  check (state <> 'hidden' or kind = 'journal'),
  check (state <> 'receiving' or kind = 'event')
);

alter table public.google_calendar_targets enable row level security;
alter table public.google_calendar_links enable row level security;
drop policy if exists targets_deny_clients on public.google_calendar_targets;
create policy targets_deny_clients on public.google_calendar_targets
  as restrictive for all to anon, authenticated using (false) with check (false);
drop policy if exists links_deny_clients on public.google_calendar_links;
create policy links_deny_clients on public.google_calendar_links
  as restrictive for all to anon, authenticated using (false) with check (false);
revoke all (sync_enabled, sync_last_at, sync_until) on public.google_calendar_connections
  from public, anon, authenticated;
revoke all on table public.google_calendar_targets, public.google_calendar_links
  from public, anon, authenticated, service_role;
revoke all (user_id, id, account_hash, calendar_id) on public.google_calendar_targets
  from public, anon, authenticated, service_role;
revoke all (user_id, target_id, record_id, google_id, retired_ids, kind, source, state, base_hash)
  on public.google_calendar_links from public, anon, authenticated, service_role;
grant select, insert, delete on table public.google_calendar_targets to service_role;
grant select, insert, update on table public.google_calendar_links to service_role;

-- The local write and its checkpoint must commit together. Otherwise a lost
-- response followed by a restore or purge can undo that user's next action.
create or replace function public.apply_google_calendar_event(
  p_user_id uuid, p_target_id uuid, p_record_id uuid, p_google_id text,
  p_state text, p_base_hash text, p_expected_updated_at timestamptz,
  p_patch jsonb, p_next_hash text
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  is_removal boolean := p_next_hash is null;
  stamp timestamptz := (p_patch->>'updated_at')::timestamptz;
begin
  if stamp is null or (p_patch->>'category_id') is distinct from
    (case when is_removal then '__trash' else '__calendar_event' end)
    or jsonb_typeof(p_patch->'data') is distinct from 'object' then
    return false;
  end if;
  if is_removal and (p_patch#>>'{data,record,id}' is distinct from p_record_id::text
    or p_patch#>>'{data,record,category_id}' is distinct from '__calendar_event') then
    return false;
  end if;

  perform 1 from public.google_calendar_links
    where user_id = p_user_id and target_id = p_target_id and record_id = p_record_id
      and google_id = p_google_id and kind = 'event' and state = p_state
      and base_hash is not distinct from p_base_hash for update;
  if not found then return false; end if;

  if p_expected_updated_at is null then
    if is_removal or p_state = 'deleted' then return false; end if;
    insert into public.records (id, user_id, category_id, occurred_on, title, data, updated_at, visibility)
      values (p_record_id, p_user_id, '__calendar_event', (p_patch->>'occurred_on')::date,
              p_patch->>'title', p_patch->'data', stamp, 'private')
      on conflict (id) do nothing;
  else
    update public.records set
      category_id = p_patch->>'category_id', title = p_patch->>'title', data = p_patch->'data',
      occurred_on = case when is_removal then occurred_on else (p_patch->>'occurred_on')::date end,
      updated_at = stamp, visibility = 'private', amount = 0, income_amount = 0, rating = null
    where user_id = p_user_id and id = p_record_id and updated_at = p_expected_updated_at
      and (category_id = '__calendar_event' or (not is_removal and category_id = '__trash'
        and data#>>'{record,id}' = p_record_id::text and data#>>'{record,category_id}' = '__calendar_event'));
  end if;
  if not found then return false; end if;

  update public.google_calendar_links
    set state = case when is_removal then 'deleted' else 'live' end, base_hash = p_next_hash
    where user_id = p_user_id and target_id = p_target_id and record_id = p_record_id;
  if not found then raise exception 'checkpoint unavailable'; end if;
  return true;
end
$$;
revoke all on function public.apply_google_calendar_event(uuid,uuid,uuid,text,text,text,timestamptz,jsonb,text)
  from public, anon, authenticated;
grant execute on function public.apply_google_calendar_event(uuid,uuid,uuid,text,text,text,timestamptz,jsonb,text)
  to service_role;

commit;
