import assert from 'node:assert/strict';
import test from 'node:test';
import { buildQueries, chooseCandidate, rankCandidates } from '../server/muse/tmdbSearch.mjs';

const classic = {
  media_type: 'movie', id: 841, title: '듄', original_title: 'Dune', release_date: '1984-12-14', popularity: 1e6,
};
const first = {
  ...classic, id: 438631, release_date: '2021-09-15', poster_path: '/dune.jpg', popularity: 1,
};
const second = {
  ...classic, id: 693134, title: '듄: 파트 2', original_title: 'Dune: Part Two', release_date: '2024-02-27',
};
const dunes = [classic, second, first, { ...first }];
const select = (q, rows = dunes) => chooseCandidate(q, rankCandidates(q, 'all', rows));

test('bounded queries preserve the original, compact names, parsed base, part number and known aliases', () => {
  assert.deepEqual(buildQueries('듄 파트1'), ['듄 파트1', '듄파트1', '듄', '듄 1', 'dune part one', 'dune']);
  assert.deepEqual(buildQueries('듄'), ['듄', 'dune']);
  assert.deepEqual(buildQueries('1984'), ['1984']);
  assert.deepEqual(buildQueries('수원'), ['수원']);
  assert.deepEqual(buildQueries('Taxi'), ['Taxi', 'taxi']);
  assert.deepEqual(buildQueries('?!'), []);
  for (const q of ['Dune : PART ONE', '듄 파트1 (2021)', '듄1', '듄1편', '듄파트 원', '듄 part1']) {
    const queries = buildQueries(q);
    assert.ok(queries.includes(q) && queries.includes('dune part one'), q);
    assert.ok(queries.length <= 6 && queries.length === new Set(queries).size, q);
  }
  assert.ok(buildQueries('킹덤시즌쓰리').includes('킹덤 3'));
  assert.ok(buildQueries('킹덤 시즌1').includes('킹덤'));
  assert.ok(buildQueries('록키 Ⅲ').includes('록키 3'));
  assert.ok(buildQueries('Rocky II').includes('rocky 2'));
});

test('Dune part names select the matching returned movie despite popular homonyms or sequels', () => {
  for (const q of ['듄 파트1', '듄파트원', '듄 파트 원', '듄1', '듄 1편', 'Dune Part One', 'Dune part1', '듄 파트Ⅰ']) {
    const candidates = rankCandidates(q, 'movie', dunes);
    assert.equal(candidates.length, 3);
    assert.deepEqual(candidates[0], {
      tmdbId: 438631, tmdbMediaType: 'movie', title: '듄', originalTitle: 'Dune', releaseYear: 2021,
      posterUrl: 'https://image.tmdb.org/t/p/w342/dune.jpg', popularity: 1, matchScore: 100,
    }, q);
    assert.equal(chooseCandidate(q, candidates), candidates[0]);
  }
  for (const q of ['듄 파트2', '듄: 파트 투', '듄II', 'Dune II', 'DuneⅡ', 'Dune: Part Two', '듄 2편 (2024)']) {
    assert.equal(select(q)?.tmdbId, 693134, q);
  }
});

test('the localized 1984 title, a miniseries and part 3 cannot displace the requested Dune film', () => {
  const rows = [
    { ...classic, title: '사구' },
    { media_type: 'tv', id: 19566, name: '듄', first_air_date: '2000-12-03', popularity: 10000 },
    { ...second, id: 1170608, title: '듄: 파트 3', original_title: 'Dune: Part Three' },
    first, second,
  ];
  assert.equal(select('듄', rows), null);
  assert.equal(select('듄 1984', rows)?.tmdbId, 841);
  assert.equal(select('듄파트원', rows)?.tmdbId, 438631);
  assert.equal(select('듄 파트2', rows)?.tmdbId, 693134);
});

test('auto search refuses weak, missing, conflicting and ambiguous matches, including incomplete Dune hits', () => {
  const [a, b] = rankCandidates('듄', 'all', dunes);
  assert.equal(a.matchScore, b.matchScore);
  assert.equal(a.tmdbId, 841);
  assert.equal(select('듄'), null);
  assert.equal(select('Dune', [first]), null);
  assert.equal(select('듄 파트1', [classic, second]), null);
  assert.equal(select('듄 파트1', [{ ...first, media_type: 'tv', name: '듄' }]), null);
  assert.equal(select('듄 파트1', [{ ...first, title: '새 영화', original_title: 'Other' }]), null);
  assert.equal(select('듄 2', [classic, first]), null);
  assert.equal(select('듄 파트1 1984'), null);
  assert.equal(select('듄 1984', [first]), null);
  assert.equal(select('듄 (2021)')?.tmdbId, 438631);
  assert.equal(select('듄2021년')?.tmdbId, 438631);
  assert.equal(select('1984 Dune')?.tmdbId, 841);
  assert.equal(select('다른 작품'), null);
  assert.equal(select('제목', []), null);
  assert.equal(select('제목', [{ ...first, title: '제목 모음' }]), null);
  assert.equal(chooseCandidate('제목', [{ matchScore: 89 }]), null);
  assert.equal(chooseCandidate('제목', [{ matchScore: 98 }, { matchScore: 87 }]), null);
});

test('rank Korean, English and Roman sequels by localized and original title without relying on a lookup table', () => {
  const rows = [
    { ...classic, id: 1, title: '록키', original_title: 'Rocky' },
    { ...classic, id: 2, title: '록키 2', original_title: 'Rocky II' },
    { ...first, id: 3, title: '록키 3', original_title: 'Rocky III' },
  ];
  for (const q of ['록키 파트쓰리', '록키3', '록키 Ⅲ', 'Rocky Part Three']) assert.equal(select(q, rows)?.tmdbId, 3, q);
  assert.equal(select('Rocky', rows)?.tmdbId, 1);
  assert.equal(select('록키 1편', rows), null);
  assert.equal(select('Rocky', [...rows, { ...rows[0], id: 4, popularity: 1 }]), null);
});

test('movie and TV hits retain separate identities, season evidence stays manual, output is bounded and allowlisted', () => {
  const movie = { ...first, title: '킹덤', original_title: 'Kingdom' };
  const tv = { media_type: 'tv', id: first.id, name: '킹덤', original_name: 'Kingdom', first_air_date: '2019-01-25', extra: 42 };
  const rows = [movie, tv, movie, tv, { ...movie, id: -1 }, { ...tv, id: 12, adult: true }, { ...tv, media_type: 'person' }, null];
  assert.equal(rankCandidates('킹덤', 'all', rows).length, 2);
  assert.deepEqual(rankCandidates('킹덤', 'tv', rows), [{
    tmdbId: first.id, tmdbMediaType: 'tv', title: '킹덤', originalTitle: 'Kingdom',
    releaseYear: 2019, popularity: 0, posterUrl: null, matchScore: 96,
  }]);
  assert.equal(rankCandidates('킹덤', 'movie', rows).length, 1);
  assert.equal(rankCandidates('킹덤 시즌1', 'all', rows)[0].tmdbMediaType, 'tv');
  assert.equal(select('킹덤 시즌1', rows), null);
  assert.equal(select('킹덤', rows), null);
  assert.equal(select('Kingdom 2019', rows)?.tmdbMediaType, 'tv');
  const many = Array.from({ length: 15 }, (_, i) => ({ ...tv, id: i + 1, popularity: i }));
  const results = rankCandidates('킹덤', 'all', many);
  assert.equal(results.length, 10);
  assert.equal(results[0].tmdbId, 15);
});
