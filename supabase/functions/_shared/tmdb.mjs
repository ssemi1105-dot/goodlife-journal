import { CATEGORY_MAP } from '../../../src/data/categoryDefinitions.js';

export const TMDB_LANGUAGE = 'ko-KR';

// The v3 credential is a query parameter. Never surface fetch exceptions
// (which may include the full URL), upstream bodies or redirects.
export async function tmdbJson(path, key, query = '', send = fetch) {
  const params = new URLSearchParams({ language: TMDB_LANGUAGE, api_key: key });
  if (query) {
    params.set('query', query);
    params.set('include_adult', 'false');
  }
  let code = 'tmdb_unavailable';
  try {
    const response = await send('https://api.themoviedb.org/3/' + path + '?' + params, {
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const body = await response.json();
      if (body && body.success !== false) return body;
    } else if (!query && response.status === 404) code = 'tmdb_not_found';
  } catch {
    // Intentionally discard exceptions, including timeouts and JSON errors.
  }
  throw Object.assign(new Error(code), { code });
}

export function tmdbPosterUrl(path) {
  if (typeof path !== 'string' || !/^\/[\w-]{1,180}\.(?:jpe?g|png|webp|avif)$/i.test(path)) return null;
  return `https://image.tmdb.org/t/p/w342${path}`;
}

// Search returns genre IDs, whereas the movie and TV detail endpoints return
// localized names. Both produce the exact object selected by FieldInput.
export function mapTmdbTitle(item, mediaType, genreMap = {}) {
  const posterUrl = tmdbPosterUrl(item.poster_path);
  const names = Array.isArray(item.genres)
    ? item.genres.map(genre => genre?.name)
    : (item.genre_ids || []).map(id => genreMap[id]);
  return {
    id: item.id,
    title: item.title || item.name,
    mediaType,
    year: String(item.release_date || item.first_air_date || '').slice(0, 4),
    posterPath: posterUrl ? item.poster_path : null,
    posterUrl,
    genres: names.filter(name => typeof name === 'string' && name.trim()),
    overview: item.overview || '',
  };
}

const validGenres = new Set(CATEGORY_MAP.video.fields.find(field => field.id === 'detailGenres').options);
const aliases = new Map([
  ['Science Fiction', ['SF']], ['공상과학', ['SF']],
  ['Sci-Fi & Fantasy', ['SF', '판타지']], ['SF & 판타지', ['SF', '판타지']],
  ['Action & Adventure', ['액션']], ['액션 & 모험', ['액션']],
  ['War & Politics', ['전쟁']], ['전쟁 & 정치', ['전쟁']],
]);

function videoType({ mediaType, genres }) {
  if (mediaType === 'movie') return '영화';
  if (genres.some(name => ['애니메이션', 'Animation'].includes(name))) return '애니';
  if (genres.some(name => ['다큐멘터리', 'Documentary'].includes(name))) return '다큐';
  if (genres.some(name => ['리얼리티', '토크', '토크쇼', 'Reality', 'Talk'].includes(name))) return '예능';
  return '드라마';
}

// Keep every original genre in title.genres, even if the editor doesn't
// offer it as a separate selection in detailGenres.
export function tmdbVideoDefaults(title) {
  const genres = title.genres.flatMap(name => aliases.get(name) ?? [name]);
  const detailGenres = [...new Set(genres.filter(name => validGenres.has(name)))];
  if (genres.length && !detailGenres.length) detailGenres.push('기타');
  return { mediaType: videoType(title), detailGenres };
}
