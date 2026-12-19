import { credential, errorResponse, fail, json, readBody, routeFor } from '../server/muse/http.mjs';

// Vercel forwards only this app's API requests to its configured Supabase
// function. No database credential or user session storage on this host.
export function gateway(env, send = fetch) {
  return async request => {
    try {
      const url = new URL(request.url);
      const route = routeFor(url.pathname);
      const method = request.method;
      if (!route.methods.includes(method)) return errorResponse('method_not_allowed', { Allow: route.methods.join(', ') });
      const token = credential(request, route);
      if (url.search.length > 2048) fail('invalid_input');
      const body = await readBody(request);
      const origin = env.VITE_SUPABASE_URL?.replace(/\/$/, '');
      if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origin)) fail('not_configured');
      const response = await send(origin + '/functions/v1/muse-api' + url.pathname + url.search, {
        method, headers: { Authorization: 'Bearer ' + token,
          ...(method !== 'GET' && { 'Content-Type': 'application/json' }) },
        body: method === 'GET' ? undefined : JSON.stringify(body),
        credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(25000),
      });
      const result = await response.json();
      if (!response.ok) return errorResponse(result?.error?.code, undefined, result?.error?.candidates);
      if (![200, 201].includes(response.status) || !result || !Object.hasOwn(result, 'data')) fail('unavailable');
      return json(result, response.status);
    } catch (error) { return errorResponse(error?.code); }
  };
}

export default { fetch: gateway(process.env) };
