import assert from 'node:assert/strict';
import test from 'node:test';
import { B, fixture, makeRow } from './helpers/museFixture.mjs';

const date = '2026-12-19';
const note = { date, title: '듄 파트1', rating: 3.5, memo: '설명없이 이걸 어떻게 이해하냐' };
const film = { tmdbId: 438631, tmdbMediaType: 'movie' };
const video = data => ({ category_id: 'video', data });
const key = 'mock-tmdb-secret';
const dune = {
  id: film.tmdbId, title: '듄', original_title: 'Dune', release_date: '2021-09-15', popularity: 5,
  genres: [{ id: 878, name: 'SF' }, { id: 18, name: '드라마' }],
  poster_path: '/dune.jpg', overview: '아라키스의 모래 언덕', private: key,
};
const tv = {
  id: 101, name: '방송', original_name: 'Show', first_air_date: '2023-01-02',
  genres: [{ id: 18, name: '드라마' }], poster_path: null, overview: '소개', popularity: 12,
};
const movies = [
  { ...dune, id: 841, release_date: '1984-12-14', popularity: 9000 },
  { ...dune, id: 693134, title: '듄: 파트 2', original_title: 'Dune: Part Two', release_date: '2024-02-27', popularity: 500 },
  dune,
];

function respond({ pathname, searchParams }) {
  if (pathname === '/3/movie/438631') return Response.json(dune);
  if (pathname === '/3/tv/101') return Response.json(tv);
  if (pathname === '/3/search/tv') return Response.json({ results: [tv, { ...tv, id: 102, media_type: 'movie' }] });
  if (pathname === '/3/search/multi' || pathname === '/3/search/movie') {
    // Only the base title matches. Multiple variants can return the same IDs.
    const results = /^(듄|dune)$/i.test(searchParams.get('query')) ? movies : [];
    return Response.json({ results: pathname.endsWith('/multi')
      ? results.map(item => ({ ...item, media_type: 'movie' })) : results });
  }
  return Response.json({ status_message: key }, { status: 404 });
}

async function setup(reply = respond, tmdbKey = key) {
  const calls = [];
  const f = fixture({ tmdbKey, tmdbFetch: async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    calls.push({ url, init, req });
    return reply(url);
  } });
  return { ...f, calls, token: (await f.issue()).token };
}

const inputs = ['tmdbId', 'tmdbMediaType', 'tmdbAutoSearch'];
test('TMDB input fields are optional and restricted to categories with a TMDB field', async () => {
  const { call, token } = await setup();
  for (const category of (await call('v1/categories', token)).data) {
    const controls = category.fields.filter(field => inputs.includes(field.id));
    assert.deepEqual(controls.map(field => field.id).sort(), category.id === 'video' ? [...inputs].sort() : []);
    for (const field of controls) assert.ok(!field.required && field.inputOnly && !field.readOnly);
  }
});

test('Muse POST saves the app title object and poster while projecting only safe details', async () => {
  const { call, token, calls, tables } = await setup();
  const { data: entry } = await call('v1/entries', token, 'POST', video({ ...note, ...film }), 201);
  assert.equal(calls.length, 1);
  const { url, init, req } = calls[0];
  assert.equal(url.origin + url.pathname, 'https://api.themoviedb.org/3/movie/438631');
  assert.equal(url.searchParams.get('language'), 'ko-KR');
  assert.equal(req.redirect, 'error');
  assert.ok(init?.signal instanceof AbortSignal);
  assert.ok(!req.url.includes(token) && !req.headers.get('authorization')?.includes(token));
  const row = tables.records[0];
  const poster = 'https://image.tmdb.org/t/p/w342/dune.jpg';
  assert.deepEqual(row.data.title, {
    id: dune.id, title: note.title, mediaType: 'movie', year: '2021', posterPath: '/dune.jpg', posterUrl: poster,
    genres: ['SF', '드라마'], overview: dune.overview,
  });
  assert.equal(row.data.tmdbId, dune.id);
  assert.equal(row.data.tmdbPosterUrl, poster);
  assert.equal(row.data.mediaType, '영화');
  assert.deepEqual(row.data.detailGenres, ['SF', '드라마']);
  assert.ok(!JSON.stringify(row).includes(key));
  row.data.title.signedUrl = key;
  const fetched = (await call('v1/entries/' + entry.id, token)).data;
  assert.deepEqual(fetched, entry);
  assert.equal(entry.title, note.title);
  assert.equal(entry.data.title, note.title);
  assert.equal(entry.data.tmdb.id, dune.id);
  assert.equal(entry.data.tmdb.posterUrl, poster);
  assert.equal(entry.data.tmdb.year, '2021');
  assert.deepEqual(entry.data.tmdb.genres, ['SF', '드라마']);
  for (const input of inputs) assert.ok(!Object.hasOwn(entry.data, input));
});

test('ID takes precedence over automatic search, keeps supplied classifications and handles TV details', async () => {
  const { call, token, calls } = await setup();
  const data = { date, ...film, tmdbAutoSearch: true, mediaType: '애니', detailGenres: ['액션'] };
  const movie = (await call('v1/entries', token, 'POST', video(data), 201)).data;
  assert.equal(movie.title, '듄');
  assert.equal(movie.data.mediaType, '애니');
  assert.deepEqual(movie.data.detailGenres, ['액션']);
  const series = (await call('v1/entries', token, 'POST', video({ date, tmdbId: 101, tmdbMediaType: 'tv' }), 201)).data;
  assert.equal(series.title, '방송');
  assert.equal(series.data.mediaType, '드라마');
  assert.equal(series.data.tmdb.mediaType, 'tv');
  assert.equal(series.data.tmdb.year, '2023');
  assert.deepEqual(calls.map(c => c.url.pathname), ['/3/movie/438631', '/3/tv/101']);
});

test('plain titles work offline, PATCH by ID preserves other values and guards both stale and racing writes', async () => {
  const { call, token, calls, tables, options } = await setup();
  const { data: original } = await call('v1/entries', token, 'POST', video({ ...note, detailGenres: ['액션'] }), 201);
  const row = tables.records[0], path = 'v1/entries/' + original.id;
  assert.equal(row.data.title, note.title);
  assert.equal(original.data.tmdb, undefined);
  assert.equal(calls.length, 0);
  const { data: updated } = await call(path, token, 'PATCH', { updated_at: original.updated_at, data: film });
  assert.equal(row.data.title.id, dune.id);
  assert.equal(row.data.tmdbPosterPath, '/dune.jpg');
  assert.equal(updated.data.title, dune.title);
  assert.deepEqual(updated.data.detailGenres, ['액션']);
  assert.deepEqual([updated.occurred_on, updated.rating, updated.data.memo], [date, note.rating, note.memo]);
  const stale = await call(path, token, 'PATCH', { updated_at: original.updated_at, data: film }, 409);
  assert.equal(stale.error.code, 'conflict');
  assert.equal(calls.length, 1);
  options.beforeWrite = () => { row.updated_at = '2099-12-19T00:00:00Z'; };
  await call(path, token, 'PATCH', { data: { ...film, title: '바뀐 제목' } }, 409);
  assert.equal(row.data.title.title, '듄');
});

test('linking keeps prior viewing dates, status and episodes, and accepts the template title placeholder', async () => {
  const { call, token, tables } = await setup();
  const fields = {
    watchPeriod: { start: '2026-12-18', end: date }, watchStatus: '중단', episodeStart: 1, episodeEnd: 2,
  };
  const { data } = await call('v1/entries', token, 'POST', video({ ...note, ...fields }), 201);
  const { data: updated } = await call('v1/entries/' + data.id, token, 'PATCH', {
    data: { ...film, title: note.title }, updated_at: data.updated_at,
  });
  // The app displays data.date for films and the range start for series.
  // Both stored dates must survive the type inference.
  assert.equal(tables.records[0].occurred_on, data.occurred_on);
  assert.equal(updated.occurred_on, note.date);
  for (const [field, value] of Object.entries({ ...note, ...fields })) assert.deepEqual(updated.data[field], value);
  assert.equal(tables.records[0].data.startDate, fields.watchPeriod.start);
  assert.equal(tables.records[0].data.endDate, date);
  const template = (await call('v1/categories', token)).data.find(c => c.id === 'video').template;
  const fromTemplate = await call('v1/entries', token, 'POST',
    video({ ...template.data, date, ...film, mediaType: '', detailGenres: [] }), 201);
  assert.equal(fromTemplate.data.title, '듄');
  assert.equal(fromTemplate.data.data.mediaType, '영화');
  assert.deepEqual(fromTemplate.data.data.detailGenres, ['SF', '드라마']);
  assert.equal((await call('v1/entries?category_id=video&q=모래', token)).pagination.total, 0);
});

test('invalid IDs, missing pairs, raw objects and controls on other categories are rejected before writing', async () => {
  const { call, token, calls, tables } = await setup();
  for (const [patch, code, missing] of [
    [{ tmdbId: 1 }, 'tmdb_media_type_required', 'tmdbMediaType'],
    [{ tmdbMediaType: 'movie' }, 'tmdb_id_required', 'tmdbId'],
    ...[0, -1, 1.2, '438631', null, Number.MAX_SAFE_INTEGER + 1].map(tmdbId => [{ ...film, tmdbId }, 'tmdb_invalid_id']),
    [{ ...film, tmdbMediaType: 'all' }, 'tmdb_invalid_media_type'],
    [{ tmdbAutoSearch: 'true' }, 'invalid_input'],
    [{ title: { id: 123, title: '이름' } }, 'invalid_input'],
  ]) {
    const { error } = await call('v1/entries', token, 'POST', video({ ...note, ...patch }), 400);
    assert.equal(error.code, code);
    if (missing) assert.ok(error.message.includes(missing));
  }
  await call('v1/entries', token, 'POST', { category_id: 'meeting', data: { date, meetingName: '점심', ...film } }, 400);
  assert.equal(tables.records.length, 0);
  assert.equal(calls.length, 0);
});

test('TMDB errors never leak upstream values or leave a partial change', async () => {
  for (const [reply, status, code] of [
    [() => Response.json({ status_message: key }, { status: 404 }), 400, 'tmdb_not_found'],
    [() => Response.json({ status_message: key }, { status: 500 }), 502, 'tmdb_unavailable'],
    [() => { throw new Error(key); }, 502, 'tmdb_unavailable'],
    [() => Response.json({ ...dune, id: 841 }), 502, 'tmdb_unavailable'],
    [() => Response.json({ ...dune, overview: 'error ' + key }), 502, 'tmdb_unavailable'],
    [() => Response.json({ ...dune, overview: key }), 502, 'tmdb_unavailable'],
    [() => new Response(key), 502, 'tmdb_unavailable'],
    [respond, 503, 'tmdb_not_configured'],
  ]) {
    const { call, token, tables, trace } = await setup(reply, status === 503 ? '' : key);
    const { data: original } = await call('v1/entries', token, 'POST', video(note), 201);
    const before = structuredClone(tables.records);
    const post = await call('v1/entries', token, 'POST', video({ ...note, ...film }), status);
    const patch = await call('v1/entries/' + original.id, token, 'PATCH', { data: { ...film, memo: '수정' } }, status);
    assert.equal(post.error.code, code);
    assert.equal(patch.error.code, code);
    assert.deepEqual(tables.records, before);
    assert.equal(trace.filter(t => t.table === 'records' && t.method !== 'GET').length, 1);
  }
});

const search = (q, type = 'all') => 'v1/tmdb/search?' + new URLSearchParams({ q, media_type: type });
test('GET combines variants, deduplicates hits and honors movie and TV filters', async () => {
  const { call, token, calls } = await setup();
  for (const q of ['듄 파트1', '듄파트원', '듄1', '듄 1편', 'Dune Part One', '듄 파트2']) {
    const { data } = await call(search(q, 'movie'), token);
    assert.equal(data.length, 3);
    assert.deepEqual(new Set(data.map(c => c.tmdbId)), new Set([841, 438631, 693134]));
    assert.equal(data[0].tmdbId, q === '듄 파트2' ? 693134 : 438631);
    assert.ok(data[0].matchScore > data[1].matchScore);
    assert.ok(data.every(c => c.tmdbMediaType === 'movie'));
  }
  assert.ok(calls.every(c => c.url.pathname === '/3/search/movie' &&
    c.url.searchParams.get('language') === 'ko-KR' && c.url.searchParams.get('include_adult') === 'false'));
  const { data: shows } = await call(search('방송', 'tv'), token);
  assert.equal(shows.length, 1);
  assert.equal(shows[0].tmdbMediaType, 'tv');
  assert.equal(shows[0].releaseYear, 2023);
  assert.equal(shows[0].originalTitle, 'Show');
  for (const qs of ['', 'q=', 'q=...', 'q=A&q=B', 'q=A&media_type=person', 'q=A&other=yes', 'q=' + 'A'.repeat(121)]) {
    await call('v1/tmdb/search?' + qs, token, 'GET', null, 400);
  }
});

test('auto linking returns selectable candidates through Vercel on ambiguity and saves only after resolution', async () => {
  const { call, token, tables } = await setup();
  const auto = { ...note, tmdbAutoSearch: true };
  const { data: candidates } = await call('v1/tmdb/search?q=듄', token);
  assert.deepEqual(Object.keys(candidates[0]).sort(),
    ['matchScore', 'originalTitle', 'popularity', 'posterUrl', 'releaseYear', 'title', 'tmdbId', 'tmdbMediaType']);
  assert.ok(candidates.some(c => c.releaseYear === 1984));
  assert.ok(candidates.some(c => c.releaseYear === 2021));
  const { error } = await call('v1/entries', token, 'POST', video({ ...auto, title: '듄' }), 409);
  assert.equal(error.code, 'tmdb_ambiguous');
  assert.deepEqual(error.candidates, candidates);
  assert.equal(tables.records.length, 0);
  const { data } = await call('v1/entries', token, 'POST', video(auto), 201);
  assert.equal(data.data.tmdb.id, 438631);
  assert.ok(!Object.hasOwn(tables.records[0].data, 'tmdbAutoSearch'));
  const path = 'v1/entries/' + data.id;
  const before = structuredClone(tables.records);
  for (const title of ['듄', '검색 결과 없음']) {
    const result = await call(path, token, 'PATCH', { data: { title, tmdbAutoSearch: true } }, 409);
    assert.deepEqual(result.error.candidates, title === '듄' ? candidates : []);
    assert.deepEqual(tables.records, before);
  }
  const result = await call(path, token, 'PATCH', { data: { title: '듄파트원', tmdbAutoSearch: true } });
  assert.equal(result.data.title, '듄파트원');
  assert.equal(result.data.data.tmdb.id, 438631);
  const edited = await call(path, token, 'PATCH', { data: { memo: '다시 봄' } });
  assert.equal(edited.data.data.tmdb.id, 438631);
  const renamed = await call(path, token, 'PATCH', { data: { title: '다른 작품', tmdbAutoSearch: false } });
  assert.equal(renamed.data.data.tmdb, undefined);
  assert.equal(tables.records[0].data.tmdbPosterUrl, undefined);
});

test('a failed variant prevents automatic linking from an incomplete candidate list', async () => {
  const { call, token, tables } = await setup(url => url.searchParams.get('query') === note.title
    ? Response.json({ message: key }, { status: 503 }) : respond(url));
  const { error } = await call('v1/entries', token, 'POST', video({ ...note, tmdbAutoSearch: true }), 502);
  assert.equal(error.code, 'tmdb_unavailable');
  assert.equal(tables.records.length, 0);
});

test('the detail fetch must succeed even after a confident search', async () => {
  const { call, token, tables } = await setup(url => url.pathname === '/3/movie/438631'
    ? Response.json({ message: key }, { status: 429 }) : respond(url));
  const { error } = await call('v1/entries', token, 'POST', video({ ...note, tmdbAutoSearch: true }), 502);
  assert.equal(error.code, 'tmdb_unavailable');
  assert.equal(tables.records.length, 0);
});

test('TMDB respects read/write scopes and ownership before external requests', async () => {
  const { call, calls, tables, issue } = await setup();
  const read = (await issue(['read'])).token, write = (await issue(['write'])).token;
  const foreign = makeRow(B, 'video', { data: note });
  tables.records.push(foreign);
  await call(search('듄'), undefined, 'GET', null, 401);
  await call(search('듄'), write, 'GET', null, 403);
  await call(search('듄'), read, 'DELETE', null, 405);
  await call('v1/entries', read, 'POST', video({ ...note, ...film }), 403);
  await call('v1/entries/' + foreign.id, write, 'PATCH', { data: film }, 404);
  assert.equal(calls.length, 0);
  assert.ok((await call(search('듄'), read)).data.length);
  const { data } = await call('v1/entries', write, 'POST', video({ ...note, ...film }), 201);
  assert.deepEqual(Object.keys(data).sort(), ['id', 'updated_at']);
  const count = calls.length;
  await call('v1/entries/' + data.id, write, 'PATCH', { data: { tmdbAutoSearch: true } }, 400);
  assert.equal(calls.length, count);
});
