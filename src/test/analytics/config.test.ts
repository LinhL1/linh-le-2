import { describe, expect, it } from "vitest";
import { assertNoSecretsInClientEnv, isSecretSupabaseKey, readSupabaseConfig } from "@/lib/supabase/config";

// Builds an unsigned JWT-shaped string with the given payload (the signature isn't checked).
const jwt = (payload: object) =>
  ["e30", btoa(JSON.stringify(payload)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_"), "sig"].join(".");

describe("readSupabaseConfig", () => {
  it("returns null when either value is missing (site runs without a backend)", () => {
    expect(readSupabaseConfig({})).toBeNull();
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: "https://x.supabase.co" })).toBeNull();
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: "  ", VITE_SUPABASE_PUBLISHABLE_KEY: "k" })).toBeNull();
  });

  it("rejects malformed and non-HTTPS URLs", () => {
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: "not a url", VITE_SUPABASE_PUBLISHABLE_KEY: "k" })).toBeNull();
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: "http://x.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "k" })).toBeNull();
  });

  it("trims values and a trailing slash; allows a local Supabase on http://localhost", () => {
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: " https://x.supabase.co/ ", VITE_SUPABASE_PUBLISHABLE_KEY: " sb_publishable_abc " })).toEqual({
      url: "https://x.supabase.co",
      publishableKey: "sb_publishable_abc",
    });
    expect(readSupabaseConfig({ VITE_SUPABASE_URL: "http://127.0.0.1:54321", VITE_SUPABASE_PUBLISHABLE_KEY: "k" })).not.toBeNull();
  });
});

describe("secret key guard", () => {
  it("recognises secret and service_role keys, not public ones", () => {
    expect(isSecretSupabaseKey("sb_secret_abc123")).toBe(true);
    expect(isSecretSupabaseKey(jwt({ role: "service_role", iss: "supabase" }))).toBe(true);
    expect(isSecretSupabaseKey(jwt({ role: "anon", iss: "supabase" }))).toBe(false);
    expect(isSecretSupabaseKey("sb_publishable_abc123")).toBe(false);
    expect(isSecretSupabaseKey("a.b.c")).toBe(false);
  });

  it("fails the build when a VITE_ variable holds or is named like a secret", () => {
    expect(() => assertNoSecretsInClientEnv({ VITE_SUPABASE_PUBLISHABLE_KEY: "sb_secret_x" })).toThrow(/secret Supabase key/);
    expect(() => assertNoSecretsInClientEnv({ VITE_SUPABASE_PUBLISHABLE_KEY: jwt({ role: "service_role" }) })).toThrow();
    expect(() => assertNoSecretsInClientEnv({ VITE_SUPABASE_SERVICE_ROLE_KEY: "anything" })).toThrow();
    expect(() =>
      assertNoSecretsInClientEnv({ VITE_SUPABASE_URL: "https://x.supabase.co", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" }),
    ).not.toThrow();
  });
});
