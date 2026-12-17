/// <reference types="vite/client" />

// Client-side environment variables (see .env.example and docs/BACKEND.md).
// Every VITE_ value is inlined into the public JS bundle at build time: never put secrets here.
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** "true" to also record visits from `npm run dev`. */
  readonly VITE_ANALYTICS_TRACK_IN_DEV?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
