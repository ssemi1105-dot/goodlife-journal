import { fetchTftBatch } from './riot.mjs';

const errors = {
  UNAUTHORIZED: 401, FORBIDDEN: 403, INVALID: 400, NOT_READY: 503, CONFLICT: 409, DATABASE: 500,
  RIOT_KEY: 503, RIOT_NOT_FOUND: 404, RIOT_UNAVAILABLE: 502, RIOT_RATE_LIMIT: 429,
};
const fail = code => { throw Object.assign(new Error(code), { code }); };
const iso = time => new Date(time).toISOString();
const profileColumns = 'user_id,game_name,tag_line,puuid,calendar_enabled,last_synced_at,next_start,updated_at,sync_started_at';

function checked({ error, data }) {
  if (error) fail(error.code === '23505' ? 'CONFLICT' : 'DATABASE');
  return data;
}

async function readBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers.get('content-type') || '')) fail('INVALID');
  try {
    let text = '', bytes = 0;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for await (const part of req.body) {
      bytes += part.byteLength;
      if (bytes > 1024) fail('INVALID');
      text += decoder.decode(part, { stream: true });
    }
    const input = JSON.parse(text + decoder.decode());
    const keys = { status: [], calendar: ['enabled'], save: ['gameName', 'tagLine'], sync: ['older'] };
    if (!input || typeof input.action !== 'string' || !Object.hasOwn(keys, input.action)
        || Object.keys(input).some(key => key !== 'action' && !keys[input.action].includes(key))) fail('INVALID');
    if (input.action === 'calendar' && typeof input.enabled !== 'boolean') fail('INVALID');
    if (input.action === 'sync' && input.older !== undefined && typeof input.older !== 'boolean') fail('INVALID');
    if (input.action === 'save') {
      if (typeof input.gameName !== 'string' || typeof input.tagLine !== 'string') fail('INVALID');
      input.gameName = input.gameName.trim().normalize('NFC');
      input.tagLine = input.tagLine.trim().normalize('NFC');
      if (!/^[\p{L}\p{N} ]{3,16}$/u.test(input.gameName) || input.gameName.includes('  ')
          || !/^[\p{L}\p{N}]{3,5}$/u.test(input.tagLine)) fail('INVALID');
    }
    return input;
  } catch { fail('INVALID'); }
}

// Only verified JWT identity is used for ownership. Do not return raw database
// objects: PUUID, leases and service credentials must stay on the server.
async function execute({ db, owner, body, apiKey, fetchBatch, now }) {
  const ready = Boolean(apiKey);
  const owned = query => query.eq('user_id', owner);
  const profiles = () => db.from('tft_profiles');
  const one = async query => {
    const row = checked(await query.maybeSingle());
    if (row && row.user_id !== owner) fail('DATABASE');
    return row;
  };
  const read = () => one(owned(profiles().select(profileColumns)));
  const games = async () => {
    const results = [];
    let total;
    do {
      const page = await owned(db.from('tft_matches')
        .select('user_id,match_id,played_at,queue_id,placement', { count: 'exact' }))
        .order('match_id').range(results.length, results.length + 499);
      const rows = checked(page);
      if (!Array.isArray(rows) || !Number.isInteger(page.count)
        || (total !== undefined && total !== page.count) || (!rows.length && results.length !== page.count)) fail('DATABASE');
      total = page.count;
      for (const { user_id, match_id, played_at, queue_id, placement } of rows) {
        if (user_id !== owner) fail('DATABASE');
        results.push({ match_id, played_at, queue_id, placement });
      }
    } while (results.length < total);
    if (results.length !== total) fail('DATABASE');
    return results;
  };
  let profile = await read();
  let nextAllowed;
  const instant = now(), stamp = iso(instant);
  if (body.action !== 'status' && body.action !== 'save' && !profile) fail('CONFLICT');
  if (body.action === 'calendar') {
    profile = await one(owned(profiles().update({ calendar_enabled: body.enabled, updated_at: stamp }))
      .select(profileColumns));
    if (!profile) fail('CONFLICT');
  }
  if (body.action === 'save' || body.action === 'sync') {
    const lease = profile?.sync_started_at;
    if (lease && Date.parse(lease) > instant - 90_000) fail('CONFLICT');
    // An ID edit and a first import use the same compare-and-swap.
    const update = patch => {
      let query = owned(profiles().update(patch)).eq('updated_at', profile.updated_at);
      query = lease ? query.eq('sync_started_at', lease) : query.is('sync_started_at', null);
      return one(query.select(profileColumns));
    };
    if (body.action === 'save') {
      if (profile?.puuid) fail('CONFLICT');
      const fields = { game_name: body.gameName, tag_line: body.tagLine, updated_at: stamp, sync_started_at: null };
      profile = profile ? await update(fields)
        : await one(profiles().insert({ ...fields, user_id: owner }).select(profileColumns));
      if (!profile) fail('CONFLICT');
    } else {
      if (!ready) fail('NOT_READY');
      if (body.older && profile.next_start == null) fail('CONFLICT');
      profile = await update({ sync_started_at: stamp });
      if (!profile) fail('CONFLICT');
      try {
        const knownIds = (await games()).map(match => match.match_id);
        // One shared quota per key. Reserve before calling Riot, even on a failed attempt.
        const gate = () => db.from('tft_sync_gate');
        nextAllowed = now() + 30_000;
        const acquired = checked(await gate().update({ available_at: iso(nextAllowed) })
          .eq('id', 1).lte('available_at', iso(now())).select('id').maybeSingle());
        if (!acquired) {
          const current = checked(await gate().select('available_at').eq('id', 1).maybeSingle());
          const retryAfter = Math.max(1, Math.ceil((Date.parse(current?.available_at) - now()) / 1000));
          throw Object.assign(new Error('RIOT_RATE_LIMIT'), { code: 'RIOT_RATE_LIMIT', retryAfter });
        }
        let batch;
        try {
          batch = await fetchBatch({ apiKey, gameName: profile.game_name, tagLine: profile.tag_line,
            puuid: profile.puuid, knownIds, start: body.older ? profile.next_start : 0 });
        } catch (error) {
          if (error?.code === 'RIOT_RATE_LIMIT') {
            const until = iso(now() + Math.max(30, Number(error.retryAfter) || 120) * 1000);
            checked(await gate().update({ available_at: until }).eq('id', 1).lte('available_at', until)
              .select('id').maybeSingle());
          }
          throw error;
        }
        // Keep pagination progress on refresh. If a whole page is new, resume
        // immediately behind it to avoid holes after long breaks.
        const next = !batch.hasMore ? null : !body.older && batch.overlap ? profile.next_start : batch.nextStart;
        if (checked(await db.rpc('finish_tft_sync', {
          p_user_id: owner, p_sync_started_at: stamp, p_puuid: batch.puuid,
          p_next_start: next, p_matches: batch.matches,
        })) !== true) fail('CONFLICT');
      } catch (error) {
        await one(owned(profiles().update({ sync_started_at: null })).eq('sync_started_at', stamp).select('user_id'));
        throw error;
      }
      profile = await read();
      if (!profile) fail('CONFLICT');
    }
  }
  if (!profile) return { profile: null, matches: [], ready };
  const { game_name, tag_line, calendar_enabled, last_synced_at, next_start } = profile;
  return { profile: { game_name, tag_line, calendar_enabled, last_synced_at, next_start },
    matches: await games(), ready,
    ...(nextAllowed ? { retryAfter: Math.max(0, Math.ceil((nextAllowed - now()) / 1000)) } : {}) };
}

export function createTftHandler({ createClient, env, fetchBatch = fetchTftBatch, now = Date.now }) {
  return async req => {
    const origin = (env('TFT_APP_ORIGIN') || env('GOOGLE_CALENDAR_APP_ORIGIN') || 'https://goodlife-journal.vercel.app').replace(/\/$/, '');
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    const reply = (data, status = 200) => Response.json(data, { status, headers });
    if (req.headers.get('origin') !== origin) return reply({ error: 'FORBIDDEN' }, 403);
    headers['Access-Control-Allow-Origin'] = origin;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers,
      'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type' } });
    if (req.method !== 'POST') return reply({ error: 'INVALID' }, 405);
    try {
      const token = /^Bearer ([^\s]+)$/i.exec(req.headers.get('authorization') || '')?.[1];
      if (!token) fail('UNAUTHORIZED');
      const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'),
        { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
      const { data, error } = await db.auth.getUser(token);
      if (error || !data?.user?.id || data.user.is_anonymous) fail('UNAUTHORIZED');
      const owner = data.user.id;
      const allowed = (env('RIOT_TFT_USER_IDS') || '').split(',').map(value => value.trim()).includes(owner);
      const apiKey = allowed ? env('RIOT_TFT_API_KEY')?.trim() : null;
      return reply(await execute({ db, owner, body: await readBody(req), apiKey, fetchBatch, now }));
    } catch (error) {
      const code = Object.hasOwn(errors, error?.code) ? error.code : 'DATABASE';
      if (code === 'RIOT_RATE_LIMIT') {
        const retryAfter = Number.isSafeInteger(error.retryAfter) ? Math.max(1, error.retryAfter) : 30;
        headers['Retry-After'] = String(retryAfter);
        return reply({ error: code, retryAfter }, 429);
      }
      return reply({ error: code }, errors[code]);
    }
  };
}
