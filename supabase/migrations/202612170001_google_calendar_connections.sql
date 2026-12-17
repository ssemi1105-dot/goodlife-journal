-- The Edge Function verifies the signed-in user and owns all writes. The
-- browser never reads this table, even for its own connection.
begin;

create table if not exists public.google_calendar_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  google_subject text unique check (btrim(google_subject) <> ''),
  email text check (btrim(email) <> ''),
  refresh_ciphertext text,
  scopes text[],
  connected_at timestamptz,
  pending_state_hash text check (pending_state_hash ~ '^[0-9a-f]{64}$'),
  pending_challenge text check (pending_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  pending_expires_at timestamptz,
  pending_phase text,
  updated_at timestamptz not null default now(),

  -- An in-flight reauthorization keeps the original connection intact.
  constraint google_calendar_link_complete check (
    num_nonnulls(google_subject, email, refresh_ciphertext, scopes, connected_at) in (0, 5)
  ),
  constraint google_calendar_operation_complete check (
    case
      when pending_phase is null then
        num_nonnulls(pending_state_hash, pending_challenge, pending_expires_at) = 0
      when pending_phase in ('pending', 'exchanging') then
        num_nonnulls(pending_state_hash, pending_challenge, pending_expires_at) = 3
      when pending_phase = 'disconnecting' then
        pending_state_hash is null and pending_challenge is null
        and pending_expires_at is not null and google_subject is not null
      else false
    end
  )
);

alter table public.google_calendar_connections enable row level security;
-- Block accidental grants even if another migration adds a permissive policy.
drop policy if exists google_calendar_deny_clients on public.google_calendar_connections;
create policy google_calendar_deny_clients on public.google_calendar_connections
  as restrictive for all to anon, authenticated using (false) with check (false);

revoke all on table public.google_calendar_connections from public, anon, authenticated, service_role;
revoke all (user_id, revision, google_subject, email, refresh_ciphertext, scopes, connected_at,
            pending_state_hash, pending_challenge, pending_expires_at, pending_phase, updated_at)
  on table public.google_calendar_connections from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.google_calendar_connections to service_role;

commit;
