import { mapTmdbTitle, tmdbJson } from '../../supabase/functions/_shared/tmdb.mjs';
import { buildQueries, chooseCandidate, rankCandidates } from './tmdbSearch.mjs';
import { fail } from './http.mjs';

function queryText(value) {
  if (typeof value !== 'string' || value.length > 120 || /\p{Cc}/u.test(value) ||
      !/[\p{L}\p{N}]/u.test(value)) fail('invalid_input');
  return value.trim();
}

export function parseTmdbSearch(params) {
  const values = {};
  for (const [key, value] of params) {
    if (!['q', 'media_type'].includes(key) || Object.hasOwn(values, key)) fail('invalid_input');
    values[key] = value;
  }
  const mediaType = values.media_type ?? 'all';
  if (!['all', 'movie', 'tv'].includes(mediaType)) fail('invalid_input');
  return { q: queryText(values.q), mediaType };
}

// The app uses TMDB v3 with a server-only API key. Only the title/query or
// verified ID and media type go to TMDB, never a journal row or a user token.
export function createTmdb(env, send = fetch) {
  function apiKey() {
    const key = env('TMDB_API_KEY')?.trim();
    if (!key) fail('tmdb_not_configured');
    return key;
  }

  async function search(value, mediaType = 'all') {
    const q = queryText(value);
    const variants = buildQueries(q);
    if (!variants.length) fail('invalid_input');
    const key = apiKey();
    const multi = mediaType === 'all';
    const batches = await Promise.all(variants.map(async variant => {
      const body = await tmdbJson('search/' + (multi ? 'multi' : mediaType), key, variant, send);
      if (!Array.isArray(body.results)) fail('tmdb_unavailable');
      // Typed searches typically omit media_type. Never relabel a conflicting hit.
      return multi ? body.results : body.results.map(row => ({ media_type: mediaType, ...row }));
    }));
    const candidates = rankCandidates(q, mediaType, batches.flat());
    if (JSON.stringify(candidates).includes(key)) fail('tmdb_unavailable');
    return candidates;
  }

  async function resolve({ tmdbId, tmdbMediaType, tmdbAutoSearch }, title) {
    if (tmdbId === undefined && tmdbMediaType !== undefined) fail('tmdb_id_required');
    if (tmdbMediaType === undefined && tmdbId !== undefined) fail('tmdb_media_type_required');
    if (tmdbAutoSearch !== undefined && typeof tmdbAutoSearch !== 'boolean') fail('invalid_input');
    if (tmdbId === undefined) {
      if (!tmdbAutoSearch) return null;
      // Never search an existing private title on behalf of a write-only token.
      const candidates = await search(title);
      const first = chooseCandidate(title, candidates);
      if (!first) throw Object.assign(new Error('tmdb_ambiguous'), { code: 'tmdb_ambiguous', candidates });
      ({ tmdbId, tmdbMediaType } = first);
    }
    if (!Number.isSafeInteger(tmdbId) || tmdbId < 1 || tmdbId > 2147483647) fail('tmdb_invalid_id');
    if (!['movie', 'tv'].includes(tmdbMediaType)) fail('tmdb_invalid_media_type');
    const key = apiKey();
    const item = await tmdbJson(tmdbMediaType + '/' + tmdbId, key, '', send);
    const name = tmdbMediaType === 'movie' ? item.title : item.name;
    if (item.id !== tmdbId || typeof name !== 'string' || !name.trim() ||
        (item.media_type && item.media_type !== tmdbMediaType) ||
        !Array.isArray(item.genres) || item.genres.some(g => typeof g?.name !== 'string') ||
        (item.overview != null && typeof item.overview !== 'string')) fail('tmdb_unavailable');
    const selected = mapTmdbTitle(item, tmdbMediaType);
    if (JSON.stringify(selected).includes(key)) fail('tmdb_unavailable');
    selected.title = title || name.trim();
    return selected;
  }

  return { search, resolve };
}
