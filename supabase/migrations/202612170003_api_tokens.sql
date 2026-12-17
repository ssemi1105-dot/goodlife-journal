-- The signed-in settings UI calls the server. No client, including the
-- owner, may read a digest or choose a digest, user ID or scopes directly.
begin;

create table if not exists public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60 and btrim(name) <> '' and name !~ '[[:cntrl:]]'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix text not null check (token_prefix ~ '^gl_pat_[A-Za-z0-9_-]{8}$'),
  scopes text[] not null check (scopes in (
    array['read'], array['write'], array['read','write'], array['write','read']
  )),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at is null or (isfinite(expires_at) and expires_at > created_at))
);
create index if not exists api_tokens_owner_created_idx
  on public.api_tokens (user_id, created_at desc, id desc);

alter table public.api_tokens enable row level security;
drop policy if exists api_tokens_deny_clients on public.api_tokens;
create policy api_tokens_deny_clients on public.api_tokens
  as restrictive for all to anon, authenticated using (false) with check (false);

revoke all on table public.api_tokens from public, anon, authenticated, service_role;
revoke all (id, user_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_at)
  on table public.api_tokens from public, anon, authenticated, service_role;
grant select on table public.api_tokens to service_role;
grant insert (user_id, name, token_hash, token_prefix, scopes, expires_at),
      update (revoked_at, last_used_at)
  on table public.api_tokens to service_role;

-- Verify time again under the row lock. A queued authentication cannot
-- succeed after revocation or expiry, even with a slow application clock.
create or replace function public.guard_api_token_update()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
begin
  if old.revoked_at is not null then return null; end if;
  if new.revoked_at is not null then
    new.revoked_at := stamp;
    new.last_used_at := old.last_used_at;
  else
    if old.expires_at <= stamp then return null; end if;
    new.last_used_at := stamp;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_api_token_update() from public, anon, authenticated, service_role;
drop trigger if exists api_token_update_guard on public.api_tokens;
create trigger api_token_update_guard before update on public.api_tokens
  for each row execute function public.guard_api_token_update();

commit;
