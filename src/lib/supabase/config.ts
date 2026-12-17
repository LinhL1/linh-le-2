// Pure helpers for reading and checking Supabase settings. No `import.meta.env` here, so this file
// can also be imported by vite.config.ts (Node) to stop a build that would leak a secret key.

export interface SupabaseConfig {
  /** Project URL, e.g. https://abcd1234.supabase.co (public). */
  url: string;
  /** Publishable key (`sb_publishable_…`) or legacy `anon` JWT (public, safe in the browser). */
  publishableKey: string;
}

type Env = Record<string, string | boolean | undefined>;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Returns null when either value is missing or the URL is malformed: the site then runs without a backend. */
export function readSupabaseConfig(env: Env): SupabaseConfig | null {
  const url = text(env.VITE_SUPABASE_URL);
  const publishableKey = text(env.VITE_SUPABASE_PUBLISHABLE_KEY);
  if (!url || !publishableKey) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") return null;
  } catch {
    return null;
  }
  return { url: url.replace(/\/+$/, ""), publishableKey };
}

/**
 * True for keys that bypass Row Level Security and must never reach a browser:
 * new-style secret keys (`sb_secret_…`) and legacy JWTs whose payload says `"role": "service_role"`.
 */
export function isSecretSupabaseKey(key: string): boolean {
  const k = key.trim();
  if (k.startsWith("sb_secret_")) return true;
  const parts = k.split(".");
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=")));
    return payload?.role === "service_role";
  } catch {
    return false;
  }
}

/**
 * Throws if any client-exposed (`VITE_*`) variable holds a secret Supabase key or is named like one.
 * Vite copies every `VITE_*` value into the public JavaScript bundle, so this runs at build/dev start.
 */
export function assertNoSecretsInClientEnv(env: Record<string, string>): void {
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith("VITE_")) continue;
    if (/SERVICE_ROLE|SECRET/i.test(name) || isSecretSupabaseKey(value ?? "")) {
      throw new Error(
        `${name} looks like a secret Supabase key. Every VITE_ variable is published in the browser bundle, ` +
          "so only the publishable (or legacy anon) key may be used here. See docs/BACKEND.md.",
      );
    }
  }
}
