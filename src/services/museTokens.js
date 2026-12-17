import { supabase } from '../lib/supabaseClient';

const messages = {
  unauthorized: '로그인을 확인한 뒤 다시 열어주세요.',
  not_configured: '개인 API를 위한 서버 설정이 필요해요.',
  invalid_input: '토큰 이름과 권한, 만료일을 확인해주세요.',
  not_found: '이미 폐기했거나 찾을 수 없는 토큰이에요. 목록을 다시 확인해주세요.',
  rate_limited: '잠시 후에 다시 시도해주세요.',
  unavailable: '토큰 정보를 확인하지 못했어요. 잠시 후 다시 시도해주세요.',
  uncertain: '발급 결과를 확인하지 못했어요. 목록을 새로고침하고 받지 못한 토큰은 폐기해주세요.',
};

function failure(code) {
  const key = Object.hasOwn(messages, code) ? code : 'unavailable';
  return Object.assign(new Error(messages[key]), { code: key });
}

async function sessionToken(userId) {
  let session;
  try { session = (await supabase?.auth.getSession())?.data?.session; }
  catch { throw failure('unauthorized'); }
  if (!userId || session?.user?.id !== userId || !session.access_token || session.user.is_anonymous) {
    throw failure('unauthorized');
  }
  return session.access_token;
}

// Allow only metadata in the list, even if the response accidentally includes more.
function metadata(row) {
  if (!row?.id || typeof row.name !== 'string' || typeof row.token_prefix !== 'string' || !/^gl_pat_[\w-]{8}$/.test(row.token_prefix) ||
      !Array.isArray(row.scopes) || !row.scopes.length || !row.scopes.every(scope => ['read', 'write'].includes(scope))) {
    throw failure('unavailable');
  }
  const { id, name, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_at } = row;
  return { id, name, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_at };
}

// Only the signed-in user's Supabase session can manage tokens. Never use a PAT here.
export async function requestTokens(userId, method, body, signal) {
  const bearer = await sessionToken(userId);
  let response, result;
  const unknown = () => failure(method === 'POST' ? 'uncertain' : 'unavailable');
  signal.throwIfAborted();
  try {
    response = await fetch('/api/tokens', {
      method, mode: 'same-origin', cache: 'no-store', redirect: 'error', credentials: 'omit',
      referrerPolicy: 'no-referrer', signal,
      headers: { Authorization: 'Bearer ' + bearer, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    result = await response.json();
  } catch { throw unknown(); }
  if (response.status === 401) throw failure('unauthorized');
  if (!response.ok || result?.error) {
    const code = result?.error?.code;
    if (typeof code === 'string' && Object.hasOwn(messages, code)) throw failure(code);
    throw unknown();
  }
  // A session may have changed in a different tab while the response was in flight.
  await sessionToken(userId);
  signal.throwIfAborted();
  const data = result?.data;
  if (method === 'GET' && Array.isArray(data)) return data.map(metadata);
  if (method === 'PATCH' && data?.id === body.id && data.revoked_at) return metadata(data);
  if (method === 'POST' && typeof data?.token === 'string' && /^gl_pat_[\w-]{43}$/.test(data.token)
      && data.token.startsWith(data.token_prefix)) {
    return { row: metadata(data), token: data.token };
  }
  throw unknown();
}
