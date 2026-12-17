import assert from 'node:assert/strict';
import test from 'node:test';
import { A, B, fixture, login, otherLogin, makeRow } from './helpers/museFixture.mjs';
import { gateway } from '../api/muse.js';

const dining = { category_id: 'dining', data: {
  date: '2026-12-17', restaurant: '해오름', payRelation: '더치페이', peopleCount: 2,
  menuItems: [{ name: '칼국수', unitPrice: 8000, quantity: 2 }], rating: 4.5, memo: '혼잡',
} };

test('session and PAT are separate, authenticated grants work once, owner revocation stops new requests', async () => {
  const f = fixture();
  const { token, id } = await f.issue();
  assert.deepEqual((await f.call('v1/me', token)).data, { user_id: A, scopes: ['read','write'], expires_at: null });
  assert.equal((await f.call('tokens', login)).data[0].token, undefined);
  assert.deepEqual((await f.call('tokens', otherLogin)).data, []);
  for (const raw of [undefined, login, 'gl_pat_' + 'x'.repeat(43)]) await f.call('v1/me', raw, 'GET', null, 401);
  await f.call('tokens', token, 'POST', { name: 'test', scopes: ['write'] }, 401);
  await f.call('tokens', otherLogin, 'PATCH', { id, revoked: true }, 404);
  await f.call('tokens', login, 'PATCH', { id, revoked: true });
  await f.call('v1/me', token, 'GET', null, 401);
  f.options.anonymous = true;
  await f.call('tokens', login, 'GET', null, 401);
  await f.call('tokens', 'fake.login.session', 'GET', null, 401);
});

test('every journal route is limited to the owner, never shared friends, calendar or trash', async () => {
  const f = fixture();
  const a = (await f.issue()).token, b = (await f.issue(['read','write'], otherLogin)).token;
  const secret = makeRow(B, 'video', { title: '친구 영상', visibility: 'shared', amount: 9999 });
  const mine = makeRow(A, 'meeting', { amount: 23000 });
  const trash = makeRow(A, '__trash'), event = makeRow(A, '__calendar_event');
  f.tables.records.push(mine, secret, trash, event);
  f.tables.app_settings.push({ user_id: B, finance_modes: { meeting: 'excluded' } });
  assert.deepEqual((await f.call('v1/entries', a)).data.map(i => i.id), [mine.id]);
  assert.deepEqual((await f.call('v1/entries', b)).data.map(i => i.id), [secret.id]);
  assert.equal((await f.call('v1/stats/summary', a)).data.expense, 23000);
  assert.equal((await f.call('v1/entries?q=친구', a)).pagination.total, 0);
  for (const item of [secret, trash, event]) {
    const route = 'v1/entries/' + item.id;
    await f.call(route, a, 'GET', null, 404);
    await f.call(route, a, 'PATCH', { data: { memo: 'change' } }, 404);
    assert.equal(item.data.memo, undefined);
  }
  await f.call('v1/entries/' + mine.id, b, 'GET', null, 404);
  await f.call('v1/entries/' + mine.id, a, 'DELETE', null, 405);
  await f.call('v1/friends', a, 'GET', null, 404);
  assert.equal(f.tables.records.length, 4);
  for (const { table, params } of f.trace.filter(x => x.table !== 'api_tokens')) {
    assert.ok(['app_settings', 'records'].includes(table));
    assert.ok(['eq.' + A, 'eq.' + B].includes(params.user_id));
    if (table === 'records') assert.ok(params.category_id);
  }
});

test('templates, creation, nested details and field patch share app calculations and preserve photos', async () => {
  const f = fixture();
  const { token } = await f.issue();
  const templates = (await f.call('v1/categories', token)).data;
  assert.equal(templates.length, 26);
  assert.ok(templates.find(t => t.id === 'dining').fields.find(i => i.id === 'menuItems').fields.length);
  const { data: entry } = await f.call('v1/entries', token, 'POST', dining, 201);
  assert.equal(entry.amount, 8000);
  assert.equal(entry.data.menuItems[0].amount, 16000);
  const row = f.tables.records[0], path = 'v1/entries/' + entry.id;
  assert.equal(row.user_id, A);
  assert.equal(row.visibility, 'private');
  row.data.photos = [{ path: 'hidden-storage-path', signedUrl: 'private-value' }];
  row.data.menuItems[0].signedUrl = 'private-value';
  const before = await f.call(path, token);
  assert.equal(before.data.data.menuItems[0].name, '칼국수');
  assert.doesNotMatch(JSON.stringify(before), /private-value|hidden-storage-path/);
  const after = await f.call(path, token, 'PATCH', { updated_at: entry.updated_at, data: { peopleCount: 4 } });
  assert.equal(after.data.amount, 4000);
  assert.equal(after.data.data.memo, '혼잡');
  assert.equal(row.data.photos[0].path, 'hidden-storage-path');
  assert.ok(f.trace.some(x => x.table === 'records' && x.method === 'PATCH' && x.params.user_id === 'eq.' + A
    && x.params.updated_at === 'eq.' + entry.updated_at && x.params.id === 'eq.' + entry.id));
  await f.call(path, token, 'PATCH', { updated_at: entry.updated_at, data: { memo: 'old' } }, 409);
  f.options.beforeWrite = () => { row.updated_at = '2099-01-01T00:00:00Z'; };
  await f.call(path, token, 'PATCH', { data: { memo: 'race' } }, 409);
  assert.equal(row.data.memo, '혼잡');
});

test('independent scopes, no write-only disclosure of untouched data', async () => {
  const f = fixture();
  const read = (await f.issue(['read'])).token, write = (await f.issue(['write'])).token;
  await f.call('v1/entries', read, 'POST', dining, 403);
  const saved = (await f.call('v1/entries', write, 'POST', dining, 201)).data;
  assert.deepEqual(Object.keys(saved), ['id','updated_at']);
  for (const route of ['entries', 'categories', 'stats/summary', 'entries/' + saved.id]) {
    await f.call('v1/' + route, write, 'GET', null, 403);
  }
  await f.call('v1/entries/' + saved.id, read, 'PATCH', { data: { rating: 3 } }, 403);
  const response = await f.call('v1/entries/' + saved.id, write, 'PATCH', { data: { rating: 3 } });
  assert.deepEqual(Object.keys(response.data), ['id','updated_at']);
  assert.equal((await f.call('v1/entries/' + saved.id, read)).data.rating, 3);
});

test('all filters precede pagination, search covers children, stats use personal settings, real dates and all pages', async () => {
  const f = fixture();
  const { token } = await f.issue();
  f.tables.app_settings.push({ user_id: A, finance_modes: { meeting: 'excluded' } });
  f.tables.records.push(makeRow(A, 'meeting', { amount: 9000, occurred_on: '2025-01-01' }));
  for (const day of [14,15,16,17,18,19]) {
    await f.call('v1/entries', token, 'POST', { ...dining, data: { ...dining.data, date: '2026-12-' + day } }, 201);
  }
  f.tables.records.push(makeRow(A, 'salary', { income_amount: 140000 }));
  const response = await f.call('v1/entries?category_id=dining&from=2026-12-15&to=2026-12-18&q=칼국수&min_amount=8000&max_amount=8000&min_rating=4.5&page=2&page_size=2', token);
  assert.deepEqual(response.pagination, { page: 2, page_size: 2, total: 4, has_more: false });
  assert.deepEqual(response.data.map(i => i.occurred_on), ['2026-12-16','2026-12-15']);
  for (const q of ['min_amount=8001','max_amount=7999','min_rating=5','q=칼국수%25']) {
    assert.equal((await f.call('v1/entries?category_id=dining&' + q, token)).pagination.total, 0);
  }
  const stats = (await f.call('v1/stats/summary?from=2026-12-16&to=2026-12-17', token)).data;
  assert.deepEqual([stats.count, stats.expense, stats.income], [4,16000,140000]);
  assert.equal(stats.categories.find(c => c.category_id === 'meeting').expense, 0);
  assert.equal((await f.call('v1/stats/summary?category_id=dining', token)).data.count, 6);
});

test('rejects malformed data, unsupported filters, prototype keys and user/owner overrides', async () => {
  const f = fixture();
  const { token } = await f.issue();
  for (const q of ['user_id=' + B, 'from=2026-02-29', 'from=2026-11-11&to=2026-10-10', 'category_id=__trash',
    'min_amount=10&max_amount=9','q=','page=1&page=2','page=0','page_size=101','min_rating=6','min_amount=NaN']) {
    await f.call('v1/entries?' + q, token, 'GET', null, 400);
  }
  await f.call('v1/entries/bad', token, 'GET', null, 400);
  for (const payload of [null, {}, '{', '{"__proto__":{}}', { ...dining, user_id: B }, { ...dining, category_id: '__calendar_event' },
    { ...dining, data: { ...dining.data, user_id: B } }, { ...dining, data: { ...dining.data, date: '2026-02-31' } }]) {
    await f.call('v1/entries', token, 'POST', payload, 400);
  }
  await f.call('v1/entries', token, 'POST', dining, 415, 'text/plain');
  await f.call('v1/entries', token, 'POST', 'z'.repeat(65537), 413);
  assert.equal(f.tables.records.length, 0);
});

test('ownership mismatches and upstream errors fail closed and never echo keys', async () => {
  const f = fixture();
  const { token } = await f.issue();
  f.options.badOwner = true;
  await f.call('v1/entries/' + makeRow(A).id, token, 'GET', null, 503);
  f.options.dbError = true;
  await f.call('v1/me', token, 'GET', null, 503);
  const app = gateway({ VITE_SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co' },
    async () => new Response('upstream debug info', { status: 502 }));
  const reply = await app(new Request('https://app.invalid/api/v1/me', { headers: { authorization: 'Bearer ' + token } }));
  assert.equal(reply.status, 503);
  assert.doesNotMatch(await reply.text(), /upstream debug/);
});

test('a foreign holding cannot fund a sale on the authenticated account', async () => {
  const f = fixture();
  const { token } = await f.issue();
  const trade = { date: '2026-12-17', symbol: 'ABC', market: 'KR', recordType: 'buy', quantity: 10, avgBuyPrice: 8000 };
  f.tables.records.push(makeRow(B, 'investment', { data: trade }));
  const sale = { category_id: 'investment', data: { date: '2026-12-18', symbol: 'ABC', market: 'KR',
    recordType: 'sell', soldQuantity: 5, sellPrice: 9000 } };
  const result = await f.call('v1/entries', token, 'POST', sale, 400);
  assert.equal(result.error.code, 'ledger_error');
  await f.call('v1/entries', token, 'POST', { category_id: 'investment', data: trade }, 201);
  await f.call('v1/entries', token, 'POST', sale, 201);
});
