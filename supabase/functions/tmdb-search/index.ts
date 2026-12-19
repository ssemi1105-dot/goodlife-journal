import { serve } from 'https://deno.land/std@0.224.0/http/server.ts';
import { mapTmdbTitle, tmdbJson } from '../_shared/tmdb.mjs';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

let genreCache: { expiresAt: number; value: { movie: Record<number, string>; tv: Record<number, string> } } | null = null;
const GENRE_CACHE_MS = 1000 * 60 * 60 * 24;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

async function fetchGenreMap(apiKey: string) {
  if (genreCache && genreCache.expiresAt > Date.now()) return genreCache.value;

  const [movieData, tvData] = await Promise.all([
    tmdbJson('genre/movie/list', apiKey),
    tmdbJson('genre/tv/list', apiKey),
  ]);
  const movieGenres = Object.fromEntries((movieData.genres || []).map((genre: any) => [genre.id, genre.name]));
  const tvGenres = Object.fromEntries((tvData.genres || []).map((genre: any) => [genre.id, genre.name]));
  genreCache = {
    expiresAt: Date.now() + GENRE_CACHE_MS,
    value: { movie: movieGenres, tv: tvGenres },
  };
  return genreCache.value;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const apiKey = Deno.env.get('TMDB_API_KEY');
  if (!apiKey) return json({ error: 'TMDB is not configured.' }, 503);

  const { query } = await req.json().catch(() => ({ query: '' }));
  const q = String(query || '').trim();
  if (!q) return json({ results: [] });

  try {
    const [data, genreMap] = await Promise.all([
      tmdbJson('search/multi', apiKey, q),
      fetchGenreMap(apiKey),
    ]);
    const results = (data.results || [])
      .filter((item: any) => ['movie', 'tv'].includes(item.media_type))
      .slice(0, 8)
      .map((item: any) => mapTmdbTitle(item, item.media_type, genreMap[item.media_type === 'movie' ? 'movie' : 'tv']));
    if (!JSON.stringify(results).includes(apiKey)) return json({ results });
  } catch {
    // Only the generic error is returned to the app.
  }
  return json({ error: 'TMDB request failed.' }, 502);
});
