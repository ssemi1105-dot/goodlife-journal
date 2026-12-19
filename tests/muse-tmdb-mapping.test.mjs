import assert from 'node:assert/strict';
import test from 'node:test';
import { mapTmdbTitle, TMDB_LANGUAGE, tmdbPosterUrl, tmdbVideoDefaults } from '../supabase/functions/_shared/tmdb.mjs';
import { cleanRecordData } from '../src/services/recordStorage.js';

test('app search and Muse movie details yield the same stored title and poster fields', () => {
  assert.equal(TMDB_LANGUAGE, 'ko-KR');
  const movie = {
    id: 438631, title: '듄', release_date: '2021-10-20', poster_path: '/dune-1.jpg',
    overview: '사막 행성', original_title: 'Dune', popularity: 200,
  };
  const search = mapTmdbTitle({ ...movie, genre_ids: [878, 12, 999] }, 'movie', { 878: 'SF', 12: '모험' });
  const details = mapTmdbTitle({ ...movie, genres: [{ id: 878, name: 'SF' }, { id: 12, name: '모험' }] }, 'movie');
  assert.deepEqual(details, search);
  assert.deepEqual(details, {
    id: 438631, title: '듄', mediaType: 'movie', year: '2021', posterPath: '/dune-1.jpg',
    posterUrl: 'https://image.tmdb.org/t/p/w342/dune-1.jpg', genres: ['SF', '모험'], overview: '사막 행성',
  });
  const defaults = tmdbVideoDefaults(details);
  assert.deepEqual(defaults, { mediaType: '영화', detailGenres: ['SF'] });
  const data = cleanRecordData('video', { title: details, ...defaults, date: '2026-12-19' });
  assert.deepEqual(data.title.genres, ['SF', '모험']);
  assert.equal(data.tmdbPosterUrl, details.posterUrl);
  assert.equal(data.tmdbPosterPath, details.posterPath);
  assert.equal(data.tmdbTitle, '듄');
  assert.equal(data.tmdbId, 438631);
  assert.equal(data.tmdbMediaType, 'movie');
});

test('TV uses name and first air year and keeps raw genre names separate from category choices', () => {
  const tv = { id: 123, name: '시리즈', first_air_date: '2025-01-20' };
  const names = ['애니메이션', 'Action & Adventure', 'Sci-Fi & Fantasy', '판타지'];
  const title = mapTmdbTitle({ ...tv, genres: names.map(name => ({ name })) }, 'tv');
  assert.deepEqual(title, mapTmdbTitle({ ...tv, genre_ids: [0, 1, 2, 3] }, 'tv', names));
  assert.deepEqual(title, {
    id: 123, title: '시리즈', mediaType: 'tv', year: '2025', posterPath: null, posterUrl: null, genres: names, overview: '',
  });
  assert.deepEqual(tmdbVideoDefaults(title), { mediaType: '애니', detailGenres: ['액션', 'SF', '판타지'] });
  assert.deepEqual(tmdbVideoDefaults({ ...title, genres: ['다큐멘터리'] }), { mediaType: '다큐', detailGenres: ['기타'] });
  assert.deepEqual(tmdbVideoDefaults({ ...title, genres: ['Reality', '가족'] }), { mediaType: '예능', detailGenres: ['가족'] });
  assert.deepEqual(tmdbVideoDefaults(mapTmdbTitle(tv, 'tv')), { mediaType: '드라마', detailGenres: [] });
});

test('only safe TMDB poster filenames are retained', () => {
  assert.equal(tmdbPosterUrl('/abc-1_2.webp'), 'https://image.tmdb.org/t/p/w342/abc-1_2.webp');
  for (const path of [null, '', 1, '/file.svg', '//host/p.jpg', 'https://host/x.jpg', '/../x.jpg', '/x.jpg?token=x']) {
    const title = mapTmdbTitle({ poster_path: path }, 'movie');
    assert.equal(title.posterPath, null);
    assert.equal(title.posterUrl, null);
  }
});
