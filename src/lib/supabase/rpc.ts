import { getSupabase, isSupabaseConfigured } from "./client";

export type RpcFailureReason = "unconfigured" | "timeout" | "network" | "server";
export type RpcFailure = { ok: false; reason: RpcFailureReason; message?: string };
// `reason`/`message` are declared on the success branch too: the app's tsconfig has
// strictNullChecks off, which stops TypeScript from narrowing on a boolean `ok`.
export type RpcResult<T> = { ok: true; data: T; reason?: undefined; message?: undefined } | RpcFailure;

export const DEFAULT_RPC_TIMEOUT_MS = 8000;

/**
 * Calls a Postgres function exposed by Supabase (`public.<fn>`), with a timeout. Never throws:
 * every failure comes back as `{ ok: false, reason }` so callers can show a friendly message.
 * `message` carries the database error text (e.g. "guestbook_rate_limited") for `server` failures.
 */
export async function callRpc<T>(
  fn: string,
  args: Record<string, unknown> = {},
  { timeoutMs = DEFAULT_RPC_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<RpcResult<T>> {
  if (!isSupabaseConfigured) return { ok: false, reason: "unconfigured" };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const supabase = await getSupabase();
    if (!supabase) return { ok: false, reason: "network" }; // the client chunk didn't load
    const { data, error, status } = await supabase.rpc(fn, args).abortSignal(controller.signal);
    if (controller.signal.aborted) return { ok: false, reason: "timeout" };
    // supabase-js reports fetch failures (offline, DNS, CORS) as an error with HTTP status 0.
    if (error) return { ok: false, reason: status === 0 ? "network" : "server", message: error.message };
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, reason: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}
