import { authenticateToken, listTokens, issueToken, revokeToken } from './tokens.mjs';
import { categoryTemplates } from './fields.mjs';
import { parseFilters, getEntries, getSummary, getEntry, saveEntry } from './entries.mjs';
import { credential, errorResponse, fail, json, readBody, routeFor } from './http.mjs';
import { createTmdb, parseTmdbSearch } from './tmdb.mjs';

async function manageTokens(client, token, req) {
  // Ask the Auth server to validate the session. No account id from the
  // request body, URL, or decoded-but-unverified JWT is trusted.
  const { data, error } = await client.auth.getUser(token);
  const owner = data?.user?.id;
  if (error || !owner || data.user.is_anonymous) fail('unauthorized');
  if (req.method === 'GET') return json({ data: await listTokens(client, owner) });
  const body = await readBody(req);
  if (req.method === 'POST') return json({ data: await issueToken(client, owner, body) }, 201);
  return json({ data: await revokeToken(client, owner, body) });
}

export function createMuseHandler({ createClient, env, tmdbFetch }) {
  return async req => {
    try {
      const url = new URL(req.url);
      // Hosted Supabase passes /muse-api/... to the function. Local requests
      // and the integration suite can use the full gateway URL as well.
      const route = routeFor(url.pathname.replace(/^\/(?:functions\/v1\/)?muse-api(?=\/)/, ''));
      if (!route.methods.includes(req.method)) {
        return errorResponse('method_not_allowed', { Allow: route.methods.join(', ') });
      }
      const token = credential(req, route);
      const endpoint = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_ROLE_KEY');
      if (!endpoint || !key) fail('not_configured');
      const client = createClient(endpoint, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const list = route.name === 'entries' && req.method === 'GET';
      if (!list && !['summary', 'tmdbSearch'].includes(route.name) && url.search) fail('invalid_input');
      if (route.name === 'tokens') return await manageTokens(client, token, req);

      const scope = route.name === 'me' ? null : req.method === 'GET' ? 'read' : 'write';
      const identity = await authenticateToken(client, token, scope);
      const owner = identity.user_id;
      if (route.name === 'me') return json({ data: { user_id: owner, scopes: identity.scopes, expires_at: identity.expires_at } });
      if (route.name === 'categories') return json({ data: categoryTemplates() });
      const tmdb = createTmdb(env, tmdbFetch);
      if (route.name === 'tmdbSearch') {
        const { q, mediaType } = parseTmdbSearch(url.searchParams);
        return json({ data: await tmdb.search(q, mediaType) });
      }
      if (list) return json(await getEntries(client, owner, parseFilters(url.searchParams, false)));
      if (route.name === 'summary') return json({ data: await getSummary(client, owner, parseFilters(url.searchParams, true)) });
      if (req.method === 'GET') return json({ data: await getEntry(client, owner, route.id) });
      const saved = await saveEntry(client, identity, await readBody(req), route.id, tmdb);
      return json({ data: saved }, req.method === 'POST' ? 201 : 200);
    } catch (error) { return errorResponse(error?.code, undefined, error?.candidates); }
  };
}
