// Shared between the Vercel gateway and the Edge Function. Never return
// upstream error text, authentication headers, query strings or DB fields.
const errors = {
  unauthorized: [401, '인증 정보가 없거나 만료 또는 폐기되었어요.'],
  forbidden: [403, '이 작업에 필요한 토큰 권한이 없어요.'],
  not_found: [404, '요청한 항목을 찾지 못했어요.'],
  method_not_allowed: [405, '지원하지 않는 요청 방식이에요.'],
  invalid_input: [400, '입력값이나 검색 조건을 확인해주세요.'],
  too_large: [413, '요청 본문은 64KiB 이하여야 해요.'],
  unsupported_type: [415, 'JSON 본문으로 요청해주세요.'],
  conflict: [409, '다른 곳에서 기록이 변경됐어요. 최신 내용을 확인해주세요.'],
  ledger_error: [400, '투자 거래의 종목과 거래 날짜, 보유 수량을 확인해주세요.'],
  not_configured: [503, '개인 API 서버 설정을 확인해주세요.'],
  database_error: [503, '데이터를 처리할 수 없어요. 잠시 후 다시 시도해주세요.'],
  unavailable: [503, '요청을 처리할 수 없어요. 잠시 후 다시 시도해주세요.'],
};
export function fail(code) { throw Object.assign(new Error(code), { code }); }

export function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: {
    'Cache-Control': 'private, no-store', 'Vercel-CDN-Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Vary': 'Authorization', ...headers,
  } });
}

export function errorResponse(code, headers) {
  if (typeof code !== 'string' || !Object.hasOwn(errors, code)) code = 'unavailable';
  const [status, message] = errors[code];
  return json({ error: { code, message } }, status, {
    ...(status === 401 && { 'WWW-Authenticate': 'Bearer' }), ...headers,
  });
}

export function routeFor(path) {
  if (path === '/api/tokens') return { name: 'tokens', methods: ['GET', 'POST', 'PATCH'] };
  if (path === '/api/v1/me') return { name: 'me', methods: ['GET'] };
  if (path === '/api/v1/categories') return { name: 'categories', methods: ['GET'] };
  if (path === '/api/v1/stats/summary') return { name: 'summary', methods: ['GET'] };
  if (path === '/api/v1/entries') return { name: 'entries', methods: ['GET', 'POST'] };
  const match = /^\/api\/v1\/entries\/([^/]+)$/.exec(path);
  if (match) return { name: 'entry', id: match[1], methods: ['GET', 'PATCH'] };
  fail('not_found');
}

export function credential(req, route) {
  const token = /^Bearer ([^\s,]+)$/i.exec(req.headers.get('authorization') || '')?.[1];
  if (!token || token.length > 8192) fail('unauthorized');
  // A signed-in session cannot be used for journal API calls, and a PAT
  // cannot issue, list or revoke credentials.
  const pattern = route.name === 'tokens'
    ? /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/ : /^gl_pat_[\w-]{43}$/;
  if (!pattern.test(token)) fail('unauthorized');
  return token;
}

export async function readBody(req) {
  if (req.method === 'GET') return;
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') fail('unsupported_type');
  const max = 65536;
  if (Number(req.headers.get('content-length')) > max) fail('too_large');
  const reader = req.body?.getReader();
  if (!reader) fail('invalid_input');
  const bytes = new Uint8Array(max);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > max) {
      await reader.cancel().catch(() => {});
      fail('too_large');
    }
    bytes.set(value, size);
    size += value.length;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)), (key, value) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('invalid_input');
      return value;
    });
  } catch { fail('invalid_input'); }
}

export function requireKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !keys.includes(key))) fail('invalid_input');
}
