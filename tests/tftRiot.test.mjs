import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchTftBatch } from '../supabase/functions/tft-history/riot.mjs';

const apiKey = 'test-only-key';
const puuid = 'test_owner-A';
const account = { gameName: '테스트 유저', tagLine: 'KR1' };
const playedAt = '2026-12-16T15:01:01.234Z';
const origin = 'https://asia.api.riotgames.com';
const matchBase = origin + '/tft/match/v1/matches';

function detail(id, overrides = {}) {
  return {
    metadata: { match_id: id, participants: ['other', puuid] },
    info: {
      queue_id: 1100, game_datetime: Date.parse(playedAt),
      participants: [
        { puuid: 'other', placement: 8, name: 'hidden' },
        { puuid, placement: 1, units: ['unused'] },
      ],
      ...overrides,
    },
  };
}

function fixture(...responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    const value = responses.shift();
    if (value instanceof Error) throw value;
    return value instanceof Response ? value : Response.json(value);
  };
  return {
    calls,
    run: options => fetchTftBatch({ apiKey, ...account, ...options, fetchImpl }),
  };
}

test('Riot ID lookup uses Korean text, fixed Asia hosts and one protected batch deadline', async () => {
  const { run, calls } = fixture(
    { puuid, ...account }, ['KR_11', 'KR_22'], detail('KR_11'),
    detail('KR_22', {
      queue_id: 1090, game_datetime: String(Date.parse(playedAt)),
      participants: [{ puuid, placement: 8 }],
    }),
  );
  assert.deepEqual(await run(), {
    puuid, hasMore: false, nextStart: 2, overlap: false,
    matches: [
      { match_id: 'KR_11', played_at: playedAt, queue_id: 1100, placement: 1 },
      { match_id: 'KR_22', played_at: playedAt, queue_id: 1090, placement: 8 },
    ],
  });
  assert.deepEqual(calls.map(call => call.url), [
    origin + '/riot/account/v1/accounts/by-riot-id/' + encodeURIComponent(account.gameName) + '/KR1',
    matchBase + '/by-puuid/' + puuid + '/ids?start=0&count=16',
    matchBase + '/KR_11', matchBase + '/KR_22',
  ]);
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.deepEqual(call.headers, { 'X-Riot-Token': apiKey });
    assert.equal(call.redirect, 'error');
    assert.equal(call.credentials, 'omit');
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.signal, calls[0].signal);
  }
});

test('stored identity skips lookup, advances over duplicates, other regions and unsupported queues', async () => {
  const knownIds = ['KR_45'];
  const { run, calls } = fixture(
    ['KR_45', 'KR_44', 'KR_44', 'JP1_43', 'KR_42', 'KR_41'],
    detail('KR_44', { queue_id: 1160 }), detail('KR_42', { queue_id: 1130 }), detail('KR_41'),
  );
  const result = await run({ puuid, knownIds, start: 15 });
  assert.deepEqual(result, {
    puuid, nextStart: 21, hasMore: false, overlap: true,
    matches: [{ match_id: 'KR_41', played_at: playedAt, queue_id: 1100, placement: 1 }],
  });
  assert.deepEqual(knownIds, ['KR_45']);
  assert.deepEqual(calls.map(call => call.url), [
    matchBase + '/by-puuid/' + puuid + '/ids?start=15&count=16',
    matchBase + '/KR_44', matchBase + '/KR_42', matchBase + '/KR_41',
  ]);
});

test('lookahead neither consumes a detail request nor counts as overlap', async () => {
  const ids = Array.from({ length: 16 }, (_, i) => 'KR_' + (i + 1));
  const { run, calls } = fixture({ puuid }, ids, ...ids.slice(0, 15).map(id => detail(id)));
  const page = await run({ knownIds: [ids[15]] });
  assert.equal(page.hasMore, true);
  assert.equal(page.overlap, false);
  assert.equal(page.nextStart, 15);
  assert.equal(calls.length, 17);
  assert.deepEqual(page.matches.map(match => match.match_id), ids.slice(0, 15));
  assert.deepEqual(await fixture([]).run({ puuid, start: 15 }), {
    matches: [], puuid, hasMore: false, overlap: false, nextStart: 15,
  });
});

test('rate limiting immediately stops detail calls and passes along a safe retry interval', async () => {
  for (const [headers, retryAfter] of [
    [{ 'Retry-After': '67' }, 67], [{}, 120], [{ 'Retry-After': '-1' }, 120],
  ]) {
    const { run, calls } = fixture(
      ['KR_1', 'KR_2'], new Response(apiKey, { status: 429, headers }), detail('KR_2'),
    );
    await assert.rejects(run({ puuid }), {
      message: 'RIOT_RATE_LIMIT', code: 'RIOT_RATE_LIMIT', retryAfter,
    });
    assert.equal(calls.length, 2);
  }
});

test('Riot and transport failures never forward response or exception text', async () => {
  for (const [response, code] of [
    [new Response(apiKey, { status: 401 }), 'RIOT_KEY'],
    [new Response(apiKey, { status: 403 }), 'RIOT_KEY'],
    [new Response(apiKey, { status: 404 }), 'RIOT_NOT_FOUND'],
    [new Response(apiKey, { status: 503 }), 'RIOT_UNAVAILABLE'],
    [new Response(apiKey, { status: 307 }), 'RIOT_UNAVAILABLE'],
    [new Response(apiKey), 'RIOT_UNAVAILABLE'],
    [new Error(apiKey), 'RIOT_UNAVAILABLE'],
  ]) {
    const { run, calls } = fixture(response);
    await assert.rejects(run(), error => {
      assert.equal(error.message, code);
      assert.deepEqual({ ...error }, { code });
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(calls.length, 1);
  }
  await assert.rejects(fixture(['KR_1'], new Response('', { status: 404 })).run({ puuid }), {
    code: 'RIOT_UNAVAILABLE',
  });
});

test('invalid credentials, path segments or offsets cannot trigger a request', async () => {
  const { run, calls } = fixture();
  for (const input of [
    { apiKey: '' }, { apiKey: 'x\r\ny' }, { gameName: '..' }, { tagLine: 'KR1/../' },
    { gameName: ' # ' }, { puuid: '../other' }, { start: -1 }, { start: 1.5 },
  ]) await assert.rejects(run(input));
  assert.equal(calls.length, 0);
});

test('foreign IDs, malformed match documents and ambiguous participant results fail closed', async () => {
  const error = { code: 'RIOT_UNAVAILABLE' };
  for (const ids of [
    null, ['KR_1/..'], ['KR_1', null], ['KR_1?token=123'], Array(17).fill('KR_1'),
  ]) {
    const { calls, run } = fixture(ids);
    await assert.rejects(run({ puuid }), error);
    assert.equal(calls.length, 1);
  }
  for (const match of [
    detail('KR_2'), detail('KR_1', { queue_id: undefined }),
    detail('KR_1', { game_datetime: 1000000000 }), detail('KR_1', { game_datetime: null }),
    detail('KR_1', { participants: [{ puuid: 'other', placement: 1 }] }),
    detail('KR_1', { participants: [{ puuid, placement: 1 }, { puuid, placement: 3 }] }),
    ...[0, 9, 2.5, '1'].map(placement => detail('KR_1', { participants: [{ puuid, placement }] })),
  ]) await assert.rejects(fixture(['KR_1'], match).run({ puuid }), error);
});
