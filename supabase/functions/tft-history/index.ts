import { createClient } from 'npm:@supabase/supabase-js@2.105.3';
import { createTftHandler } from './handler.mjs';

Deno.serve(createTftHandler({ createClient, env: (name: string) => Deno.env.get(name) }));
