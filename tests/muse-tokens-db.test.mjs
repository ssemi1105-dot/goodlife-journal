import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { PGlite } = require(process.env.PGLITE_PACKAGE || '@electric-sql/pglite');
const migration = new URL('../supabase/migrations/202612170003_api_tokens.sql', import.meta.url);
const owner = crypto.randomUUID(), other = crypto.randomUUID();
const denied = { code: '42501' };

test('Muse PAT storage keeps digests and grants behind the server boundary', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const sql = await readFile(migration, 'utf8');
  const rows = async (text, ...values) => (await pg.query(text, values)).rows;
  const as = async (role, action) => {
    await pg.exec('set role ' + role);
    try { await action(); } finally { await pg.exec('reset role'); }
  };
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create role without_grants;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${owner}'), ('${other}');
    alter default privileges in schema public grant all on tables to public, anon, authenticated, service_role;
  `);
  await pg.exec(sql);
  const insert = (uid, hash, scopes, expiresAt = null, prefix = 'gl_pat_ABCDEF-_', name = 'Muse') => rows(`
    insert into public.api_tokens(user_id, token_hash, token_prefix, name, scopes, expires_at)
    values ($1, $2, $3, $4, $5, $6) returning *`, uid, hash, prefix, name, scopes, expiresAt);
  const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
  let token;
  await t.test('the server can issue and identify grants, but cannot replace secrets, change owners or delete', () =>
    as('service_role', async () => {
      [token] = await insert(owner, a, ['read']);
      assert.ok(token.id && token.created_at);
      assert.equal(token.revoked_at, null);
      assert.equal(token.last_used_at, null);
      assert.equal(token.expires_at, null);
      assert.deepEqual(Object.keys(token).sort(), [
        'created_at', 'expires_at', 'id', 'last_used_at', 'name', 'revoked_at', 'scopes', 'token_hash', 'token_prefix', 'user_id',
      ]);
      await insert(other, b, ['read', 'write'], new Date(Date.now() + 86400000));
      await assert.rejects(insert(other, a, ['write']), { code: '23505' });
      await assert.rejects(insert(crypto.randomUUID(), c, ['read']), { code: '23503' });
      for (const assignment of [
        'id=gen_random_uuid()', 'user_id=gen_random_uuid()', "scopes=array['write']", "name='changed'",
        "token_prefix='gl_pat_changedX'", "token_hash=repeat('d',64)", 'expires_at=null', 'created_at=now()',
      ]) await assert.rejects(rows('update public.api_tokens set ' + assignment), denied);
      await assert.rejects(rows('insert into public.api_tokens (id) values (gen_random_uuid())'), denied);
      await assert.rejects(rows('delete from public.api_tokens'), denied);
      await assert.rejects(rows('truncate public.api_tokens'), denied);
    }));

  await t.test('rejects raw tokens, malformed digests, invalid scopes and invalid deadlines', () =>
    as('service_role', async () => {
      const invalid = { code: '23514' };
      for (const scopes of [[], ['read', 'read'], ['write', 'write'], ['delete'], ['write', null], ['read', 'write', 'delete']]) {
        await assert.rejects(insert(other, c, scopes), invalid);
      }
      await assert.rejects(insert(owner, 'gl_pat_' + 'x'.repeat(43), ['read']), invalid);
      await assert.rejects(insert(owner, 'z'.repeat(64), ['read']), invalid);
      await assert.rejects(insert(owner, c, ['read'], null, 'gl_pat_' + 'x'.repeat(43)), invalid);
      await assert.rejects(insert(owner, c, ['read'], '2000-01-01T00:00:00Z'), invalid);
      await assert.rejects(insert(owner, c, ['read'], 'infinity'), invalid);
      for (const name of [' ', 'a\nb', 'a'.repeat(61)]) {
        await assert.rejects(insert(owner, c, ['read'], null, undefined, name), invalid);
      }
    }));

  await t.test('reapplying preserves tokens and strips accidental column and table grants', async () => {
    await pg.exec(`
      grant select(token_hash), update(scopes) on public.api_tokens to public, anon, authenticated, service_role;
      grant delete on public.api_tokens to anon, authenticated, service_role;
    `);
    await pg.exec(sql);
    assert.equal((await rows('select * from public.api_tokens where id=$1', token.id))[0].token_hash, a);
    assert.equal((await rows("select relrowsecurity from pg_class where oid='public.api_tokens'::regclass"))[0].relrowsecurity, true);
    for (const role of ['anon', 'authenticated', 'without_grants']) {
      await as(role, async () => {
        await pg.exec("set request.jwt.claim.sub='" + owner + "'");
        await assert.rejects(rows('select token_hash from public.api_tokens'), denied);
        await assert.rejects(rows('select name from public.api_tokens where user_id=$1', owner), denied);
        await assert.rejects(insert(owner, c, ['read']), denied);
        await assert.rejects(rows("update public.api_tokens set scopes=array['write']"), denied);
        await assert.rejects(rows('update public.api_tokens set revoked_at=now()'), denied);
        await assert.rejects(rows('delete from public.api_tokens'), denied);
      });
    }
    await as('service_role', async () => {
      await assert.rejects(rows("update public.api_tokens set scopes=array['write']"), denied);
      await assert.rejects(rows('delete from public.api_tokens'), denied);
    });
  });

  await t.test('restrictive RLS blocks future permissive policies for anonymous users and owners alike', async () => {
    await pg.exec(`
      grant select, insert, update, delete on public.api_tokens to anon, authenticated;
      create policy unintended_access on public.api_tokens for all using (true) with check (true);
    `);
    for (const role of ['anon', 'authenticated']) {
      await as(role, async () => {
        assert.deepEqual(await rows('select * from public.api_tokens'), []);
        await assert.rejects(insert(owner, c, ['read']), denied);
        assert.deepEqual(await rows('update public.api_tokens set revoked_at=now() returning id'), []);
        assert.deepEqual(await rows('delete from public.api_tokens returning id'), []);
      });
    }
    await pg.exec('drop policy unintended_access on public.api_tokens');
    await pg.exec(sql);
  });

  await t.test('conditional touches cannot outlive revocation or DB time expiry, and revocation is permanent', async () => {
    await pg.exec(`
      insert into public.api_tokens(user_id, token_hash, token_prefix, name, scopes, created_at, expires_at)
      values ('${other}', '${c}', 'gl_pat_ABCDabcd', 'Old', array['write'], now()-interval '2 days', now()-interval '1 day')
    `);
    await as('service_role', async () => {
      const touch = (uid, hash) => rows(`update public.api_tokens set last_used_at=now()
        where user_id=$1 and token_hash=$2 and revoked_at is null returning *`, uid, hash);
      const revoke = (uid, hash) => rows(`update public.api_tokens set revoked_at=now()
        where user_id=$1 and token_hash=$2 and revoked_at is null returning *`, uid, hash);
      assert.deepEqual(await touch(other, a), []);
      assert.deepEqual(await revoke(other, a), []);
      const [used] = await touch(owner, a);
      assert.ok(used.last_used_at);
      const [revoked] = await revoke(owner, a);
      assert.ok(revoked.revoked_at);
      assert.deepEqual(revoked.last_used_at, used.last_used_at);
      assert.deepEqual(await touch(owner, a), []);
      assert.deepEqual(await rows('update public.api_tokens set revoked_at=null where id=$1 returning id', token.id), []);
      assert.deepEqual(await touch(other, c), []);
      assert.equal((await revoke(other, c)).length, 1);
      assert.equal((await touch(other, b)).length, 1);
    });
  });

  await t.test('account deletion removes only that account’s credentials', async () => {
    await pg.query('delete from auth.users where id=$1', [other]);
    assert.deepEqual(await rows('select id from public.api_tokens'), [{ id: token.id }]);
  });
});
