// Riot's ACCOUNT-V1 and TFT-MATCH-V1 use regional routing for KR.
// Send the server key only to this origin, with no redirects or URL credentials.
const ORIGIN = 'https://asia.api.riotgames.com';
const MATCHES = '/tft/match/v1/matches';
const BATCH_SIZE = 15;

function fail(code = 'RIOT_UNAVAILABLE', details = {}) {
  throw Object.assign(new Error(code), { code, ...details });
}

function riotIdPart(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 64
    || /^\.{1,2}$/.test(value.trim()) || /[#/\\\x00-\x1f\x7f]/.test(value)) fail('RIOT_NOT_FOUND');
  try {
    return encodeURIComponent(value.trim());
  } catch {
    fail('RIOT_NOT_FOUND');
  }
}

async function get({ fetchImpl, apiKey, signal }, path, account = false) {
  let status, retryAfter;
  try {
    const response = await fetchImpl(ORIGIN + path, {
      method: 'GET',
      headers: { 'X-Riot-Token': apiKey },
      credentials: 'omit', redirect: 'error', signal,
    });
    status = response.status;
    if (status === 200) return await response.json();
    if (status === 429) retryAfter = Number(response.headers.get('Retry-After'));
    await response.body?.cancel();
  } catch {
    // Never propagate a transport exception or an error body to the caller.
    fail();
  }
  if (status === 401 || status === 403) fail('RIOT_KEY');
  if (status === 404 && account) fail('RIOT_NOT_FOUND');
  if (status === 429) {
    fail('RIOT_RATE_LIMIT', {
      retryAfter: Number.isSafeInteger(retryAfter) && retryAfter > 0 ? retryAfter : 120,
    });
  }
  fail();
}

function ownResult(match, matchId, puuid) {
  const info = match?.info;
  if (match?.metadata?.match_id !== matchId || !Number.isInteger(info?.queue_id)) fail();
  // Normal and ranked solo TFT only. Team and event placements differ.
  if (info.queue_id !== 1090 && info.queue_id !== 1100) return null;
  if (!Array.isArray(info.participants)) fail();
  const players = info.participants.filter(player => player?.puuid === puuid);
  if (players.length !== 1) fail();
  const { placement } = players[0];
  if (!Number.isInteger(placement) || placement < 1 || placement > 8) fail();
  const timestamp = info.game_datetime;
  if ((typeof timestamp !== 'number' && typeof timestamp !== 'string')
    || !/^\d{13}$/.test(String(timestamp)) || Number(timestamp) < Date.UTC(2019, 0, 1)) fail();
  return {
    match_id: matchId, played_at: new Date(Number(timestamp)).toISOString(),
    queue_id: info.queue_id, placement,
  };
}

export async function fetchTftBatch({
  apiKey, gameName, tagLine, puuid, knownIds = [], start = 0, fetchImpl = fetch,
}) {
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]+$/.test(apiKey)) fail('RIOT_KEY');
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(start + BATCH_SIZE)) fail();
  const client = { fetchImpl, apiKey, signal: AbortSignal.timeout(20_000) };
  if (!puuid) {
    const account = await get(client, '/riot/account/v1/accounts/by-riot-id/'
      + riotIdPart(gameName) + '/' + riotIdPart(tagLine), true);
    puuid = account?.puuid;
  }
  if (typeof puuid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(puuid)) fail();

  // One lookahead ID resolves hasMore without a second list request.
  const ids = await get(client, MATCHES + '/by-puuid/' + puuid
    + '/ids?start=' + start + '&count=' + (BATCH_SIZE + 1));
  if (!Array.isArray(ids) || ids.length > BATCH_SIZE + 1
    || !ids.every(id => typeof id === 'string' && /^[A-Z0-9]{2,6}_\d{1,20}$/.test(id))) fail();

  const seen = new Set(knownIds);
  const matches = [];
  const page = ids.slice(0, BATCH_SIZE);
  const overlap = page.some(id => seen.has(id));
  // Sequential requests let us stop immediately at a 429. At most 17 calls
  // per batch including account lookup. The handler coordinates across users.
  for (const id of page) {
    if (!id.startsWith('KR_') || seen.has(id)) continue;
    seen.add(id);
    const result = ownResult(await get(client, MATCHES + '/' + id), id, puuid);
    if (result) matches.push(result);
  }
  return { puuid, matches, overlap, hasMore: ids.length > BATCH_SIZE, nextStart: start + page.length };
}
