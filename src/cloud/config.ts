// Accounts are switched on by two public settings (Vercel environment variables, or .env.local). Without them the app works as it always has:
// everything is kept in this browser and nobody signs in. Neither value is a secret; never put a "service role" key here.
const env = import.meta.env as Record<string, string | boolean | undefined>;
export const SUPABASE_URL = String(env.VITE_SUPABASE_URL ?? '').trim();
export const SUPABASE_KEY = String(env.VITE_SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
export const cloudOn = !!(SUPABASE_URL && SUPABASE_KEY);
