import { createClient } from 'npm:@supabase/supabase-js@2.105.3';
import { createMuseHandler } from '../../../server/muse/handler.mjs';

// PATs are opaque. The handler authenticates all routes, including Auth
// server verification for the separate session-only management endpoint.
Deno.serve(createMuseHandler({ createClient, env: (name: string) => Deno.env.get(name) }));
