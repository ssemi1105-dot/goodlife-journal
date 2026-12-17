import { createClient } from 'npm:@supabase/supabase-js@2.105.3';
import { createCalendarHandler } from './handler.mjs';

Deno.serve(createCalendarHandler({ createClient, env: (key: string) => Deno.env.get(key) }));
