import type { SupabaseClient } from "@supabase/supabase-js";
import { readSupabaseConfig } from "./config";

/** Null when VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY aren't set (e.g. a fresh clone). */
export const supabaseConfig = readSupabaseConfig(import.meta.env);
export const isSupabaseConfigured = supabaseConfig !== null;

let clientPromise: Promise<SupabaseClient | null> | null = null;

/**
 * The shared Supabase client, created on first use. supabase-js is loaded with a dynamic import,
 * so it's a separate chunk that never delays the first paint. Resolves to null when Supabase isn't
 * configured or the chunk fails to load (a later call retries).
 */
export function getSupabase(): Promise<SupabaseClient | null> {
  if (!supabaseConfig) return Promise.resolve(null);
  if (!clientPromise) {
    const { url, publishableKey } = supabaseConfig;
    clientPromise = import("@supabase/supabase-js")
      .then(({ createClient }) =>
        createClient(url, publishableKey, {
          // No sign-in on this site: don't store auth tokens or read them from the URL.
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        }),
      )
      .catch(() => {
        clientPromise = null;
        return null;
      });
  }
  return clientPromise;
}
