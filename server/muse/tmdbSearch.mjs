import { tmdbPosterUrl } from '../../supabase/functions/_shared/tmdb.mjs';

const english = 'one two three four five six seven eight nine ten'.split(' ');
const roman = 'i ii iii iv v vi vii viii ix x'.split(' ');
const korean = '원 투 쓰리 포 파이브 식스 세븐 에이트 나인 텐'.split(' ');
const numbers = new Map([english, roman, korean].flatMap(words => words.map((word, i) => [word, i + 1])));
const suffix = new RegExp('(?:(파트|part|시즌|season) *)?([0-9]{1,3}|' + [...numbers.keys()].join('|') + ')( *편)?$');

// These aliases resolve an otherwise indistinguishable reboot. Only rank
// works actually returned by TMDB, and require a matching title and type.
const dune = { titles: ['듄', 'dune'], movies: { 1: 438631, 2: 693134 } };
const normalize = text => text.normalize('NFKC')
  .replace(/([a-z])(II|III|IV|VI|VII|VIII|IX)(?![\p{L}\p{N}])/gu, '$1 $2')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const compact = text => text.replaceAll(' ', '');

function parseTitle(text) {
  let base = normalize(text);
  let part = null, season = false;
  const match = suffix.exec(base);
  if (match && match.index > 0) {
    const [, marker, token, ending] = match;
    const prefix = base.slice(0, match.index);
    // Don't strip the end of a name like "Taxi", "수원" or a four-digit title.
    const number = numbers.get(token) ?? Number(token);
    const standalone = prefix.endsWith(' ') || (roman.includes(token) && /[가-힣]$/.test(prefix));
    const digits = !numbers.has(token) && !/\d$/.test(prefix);
    if (number > 0 && (marker || ending || standalone || digits)) {
      base = prefix.trim();
      part = number;
      season = marker === '시즌' || marker === 'season';
    }
  }
  return { base, key: compact(base), part, season };
}

function parseQuery(q) {
  const text = normalize(q);
  // Keep numeric titles such as "1917" intact.
  const match = /(?<!\d)((?:18|19|20)\d{2})년?(?!\d)/.exec(text);
  const other = match && text.replace(match[0], ' ').trim();
  const parsed = parseTitle(other || text);
  return { ...parsed, year: other ? Number(match[1]) : null, dune: dune.titles.includes(parsed.key) };
}

export function buildQueries(q) {
  const { base, part, season, dune: isDune } = parseQuery(q);
  if (!base) return [];
  const variants = new Set([q.trim(), compact(normalize(q)), base]);
  if (part) variants.add(base + ' ' + part);
  const en = isDune ? 'dune' : base;
  if (part && /^[a-z0-9 ]+$/.test(en)) {
    variants.add(en + (season ? ' season ' : ' part ') + (english[part - 1] || part));
  }
  if (isDune) for (const alias of dune.titles) variants.add(alias);
  variants.add(q.trim().toLowerCase());
  return [...variants].slice(0, 6);
}

function titleScore(query, candidate) {
  const names = [candidate.title, candidate.originalTitle].filter(Boolean).map(parseTitle);
  const exact = names.filter(({ key }) => key === query.key || (query.dune && dune.titles.includes(key)));
  if (!exact.length) return names.some(({ key }) => key.includes(query.key)) ? 40 : 15;

  const movie = candidate.tmdbMediaType === 'movie';
  const parts = exact.filter(name => name.part).map(name => name.part);
  // TMDB TV hits refer to the whole show and do not confirm any season.
  if (query.season) return movie ? 30 : 80;
  if (!query.part) return parts.length ? 65 : 96;
  const knownId = query.dune && dune.movies[query.part];
  if (parts.length && !parts.includes(query.part)) return 35;
  if (knownId && movie && knownId === candidate.tmdbId) return 100;
  if (knownId) return 65;
  if (parts.length) return 96;
  // The unsuffixed work might be the first film. Require manual selection.
  return query.part === 1 ? 80 : 55;
}

const text = value => typeof value === 'string' ? value.trim() : '';

export function rankCandidates(q, mediaType, rows) {
  const query = parseQuery(q);
  const found = new Map();
  for (const row of rows) {
    const type = row?.media_type;
    if (!['movie', 'tv'].includes(type) || (mediaType !== 'all' && mediaType !== type)) continue;
    if (!Number.isSafeInteger(row.id) || row.id <= 0 || row.adult === true) continue;
    // Movie and TV identifiers are in independent TMDB namespaces.
    const key = type + ':' + row.id;
    if (found.has(key)) continue;
    const movie = type === 'movie';
    const title = text(movie ? row.title : row.name);
    if (!title) continue;
    const date = text(movie ? row.release_date : row.first_air_date);
    const candidate = {
      tmdbId: row.id, tmdbMediaType: type, title,
      originalTitle: text(movie ? row.original_title : row.original_name),
      releaseYear: /^\d{4}(?:-|$)/.test(date) ? Number(date.slice(0, 4)) : null,
      posterUrl: tmdbPosterUrl(row.poster_path),
      popularity: Number.isFinite(row.popularity) ? row.popularity : 0,
    };
    const year = !query.year ? 0 : query.year === candidate.releaseYear ? 4 : -40;
    candidate.matchScore = Math.max(0, Math.min(100, titleScore(query, candidate) + year));
    found.set(key, candidate);
  }
  return [...found.values()].sort((a, b) => b.matchScore - a.matchScore || b.popularity - a.popularity).slice(0, 10);
}

export function chooseCandidate(q, candidates) {
  const [first, second] = candidates;
  if (!first || first.matchScore < 90 || (second && first.matchScore - second.matchScore < 12)) return null;
  // Even if the search page omits one adaptation, bare "Dune" is ambiguous.
  const query = parseQuery(q);
  if (query.dune && !query.part && !query.year) return null;
  return first;
}
