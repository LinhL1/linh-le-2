# Backend: Supabase visitor analytics + guestbook

The site is still a static SPA. Its only backend is a **Supabase** project (managed Postgres) that
records anonymous visits and, later, guestbook entries. The terminal's `who_was_here` command reads
live aggregates from it.

Nothing breaks without it: with no Supabase settings, the site behaves exactly as before and
`who_was_here` says the visitor log isn't connected.

- **Setup:** [Set it up](#set-it-up-step-by-step)
- **Hosting:** [Deploy](#deployment)
- **Security:** [Security model](#security-model)
- **Extending it:** [Extend it](#extending-it)

---

## What it does

| Feature | Where |
|---|---|
| Counts unique visitors and visits (sessions), per UTC day and all time | `supabase/migrations/20261116000000_visitor_analytics.sql`, `src/lib/analytics/` |
| `who_was_here` terminal command (alias `who`, `visitors`, `cat visitors.log`) | `src/retro/desktop/terminal/whoWasHere.ts` |
| Guestbook storage and API (no UI yet) | `supabase/migrations/20261116000100_guestbook.sql`, `src/lib/guestbook.ts` |

### Definitions

| Term | Meaning |
|---|---|
| **Visitor** | One browser profile. Identified by a random UUID stored in `localStorage["linhos.visitor-id"]`. The same person on a phone and a laptop counts as two visitors; clearing site data makes a new one. |
| **Visit** (session) | Activity with no gap longer than **30 minutes** (`SESSION_TIMEOUT_MS` in [identity.ts](../src/lib/analytics/identity.ts)). Same convention as Google Analytics. All tabs of the site share one visit. |
| **Page load** | Each load or refresh. It updates the current session's `page_loads` and `last_seen_at`. **It never adds a visit or a visitor.** |
| **Returning visitor (today)** | A visitor active today whose first visit was on an earlier day. |
| **Day** | A UTC calendar day (midnight to midnight UTC). The terminal labels it "today (UTC)". |

### How a refresh is kept from inflating counts

1. On load, the browser reads its visitor ID and session `{ id, lastActivity }` from `localStorage`.
2. If the last activity was < 30 min ago, it **reuses the session ID**; otherwise it makes a new one.
3. It calls `track_visit(visitor_id, session_id)`. The database does `INSERT … ON CONFLICT DO NOTHING`
   on the session's primary key: a known session only gets `page_loads + 1`. Rows are the counts,
   so a refresh changes no count. (Checked: 3 loads of one session → 1 session row, `page_loads = 3`.)

```mermaid
sequenceDiagram
    participant B as Browser (main.tsx → tracker.ts)
    participant LS as localStorage
    participant API as Supabase Data API
    participant DB as Postgres
    B->>LS: read visitor id + session {id, lastActivity}
    Note over B: idle > 30 min or none? → new session id
    B->>LS: write session {id, lastActivity: now}
    B->>API: POST /rest/v1/rpc/track_visit (publishable key)
    API->>DB: public.track_visit(...) as role anon
    DB->>DB: upsert private.visitors, private.sessions
    DB-->>B: {new_visitor, new_session}
    Note over B: later: terminal `who_was_here`
    B->>API: POST /rest/v1/rpc/get_visitor_stats
    API->>DB: aggregates only
    DB-->>B: counts + timestamps
```

---

## Security model

**Why RPC functions instead of tables with RLS policies?** The browser only ever holds a public
key, so anything it can do, anyone can do. Giving it direct table access, even behind policies,
lets people read rows or write arbitrary values. Instead:

| Layer | What it does |
|---|---|
| **`private` schema** | All tables live here. Supabase's Data API only exposes `public` (and `graphql_public`), and `anon`/`authenticated` have no `USAGE` on `private`, so no request can reach a table. Verified: `select`, `insert` and `update` as `anon` all fail with *permission denied for schema private*. |
| **RLS on every table, no policies** | A second lock in case the schema is ever exposed by mistake: no rows for anyone but the owner. |
| **`SECURITY DEFINER` functions in `public`** | The browser can only call `track_visit`, `get_visitor_stats`, `get_daily_visits`, `sign_guestbook` and `get_guestbook_entries`. They run as their owner, validate input, and return aggregates or public guestbook rows only. |
| **`set search_path = ''`** | Every name inside the functions is schema-qualified, so nobody can shadow a table or function to hijack a definer function. |
| **Explicit grants** | Postgres lets `PUBLIC` execute new functions by default. The migrations revoke that and grant `EXECUTE` only to `anon` and `authenticated`. The internal helper `private.daily_visits` isn't executable by them at all. |
| **Database clock** | All timestamps are `now()` on the server. The visitor's clock is only used to decide when to rotate the session. |
| **Constraints** | Primary keys stop duplicate visitors and sessions. A session ID that belongs to another visitor is **refused** (`analytics_session_mismatch`), not merged. Checks enforce `last_seen_at ≥ first_seen_at`, `page_loads > 0`, and guestbook lengths. |
| **Secret-key guard** | [vite.config.ts](../vite.config.ts) calls `assertNoSecretsInClientEnv` ([config.ts](../src/lib/supabase/config.ts)). `npm run dev` and `npm run build` **refuse to start** if any `VITE_` variable holds a `sb_secret_…` or `service_role` key, or is named like one. Verified with `VITE_SUPABASE_PUBLISHABLE_KEY=sb_secret_x`. |
| **No auth storage** | The client is created with `persistSession: false`, so supabase-js writes nothing to storage. |

### What is stored, and what isn't

| Stored | Not stored |
|---|---|
| random visitor UUID, first and last seen time | IP address (Supabase forwards request headers to the database, but these functions never read or store them) |
| random session UUID, start time, last seen time, page-load count | user agent, referrer, screen size, location, language |
| guestbook: the name and message a visitor types, time, and their visitor UUID | email, cookies, fingerprinting signals |

**Not tracked at all:**

- browsers that send **Do Not Track** or **Global Privacy Control**;
- automated browsers (`navigator.webdriver`: test runners, many crawlers);
- browsers where `localStorage` is blocked;
- `npm run dev`, unless `VITE_ANALYTICS_TRACK_IN_DEV=true`.

`who_was_here` tells such a visitor *why* they aren't counted.

Supabase's own infrastructure logs API requests, including IPs, for a limited time. That is outside
this database; see Supabase's privacy and log-retention docs if you need to state it in a privacy note.

### Known limitation: counts can be inflated on purpose

`track_visit` must be callable by anonymous browsers, so a script can call it with made-up UUIDs.
There's no way to fully prevent that without sign-in or a CAPTCHA. Refreshes, multiple tabs,
returning visitors and clock skew are all handled. Treat the numbers as a fun, honest-effort counter,
not audited metrics. If abuse appears, options are in
[DEVELOPMENT_NOTES.md](DEVELOPMENT_NOTES.md#-21-visitor-counts-can-be-inflated-by-scripts).

---

## Database reference

### Tables (schema `private`)

| Table | Columns | Notes |
|---|---|---|
| `visitors` | `id uuid PK`, `first_seen_at`, `last_seen_at` | one row per browser profile |
| `sessions` | `id uuid PK`, `visitor_id → visitors.id`, `started_at`, `last_seen_at`, `page_loads` | one row per visit; indexed on `started_at`, `visitor_id` |
| `guestbook_entries` | `id bigint identity PK`, `visitor_id`, `name (1–40)`, `message (1–280)`, `created_at`, `is_hidden` | `is_hidden = true` removes an entry from the public list |

**Why no `daily_analytics` table?** Daily numbers are computed from `sessions` by one function,
`private.daily_visits(days)`. A stored rollup would duplicate the same facts and could drift. At a
portfolio's volume the query takes milliseconds. If `sessions` ever reaches millions of rows, add a
rollup table filled by a scheduled job (`pg_cron`); see [Extend it](#extending-it).

### Functions (schema `public`, callable by the browser)

| Function | Returns | Used by |
|---|---|---|
| `track_visit(p_visitor_id uuid, p_session_id uuid)` | `{ new_visitor, new_session }` | [tracker.ts](../src/lib/analytics/tracker.ts) |
| `get_visitor_stats(p_visitor_id uuid default null)` | totals, today, the last 7 days, first and last visit, and `you` if the ID is known | [stats.ts](../src/lib/analytics/stats.ts) → `who_was_here` |
| `get_daily_visits(p_days int default 30)` | rows `(day, visitors, visits)`, oldest first, clamped to 1–366 days | nothing yet (for future charts) |
| `sign_guestbook(p_visitor_id uuid, p_name text, p_message text)` | the new entry | [guestbook.ts](../src/lib/guestbook.ts) |
| `get_guestbook_entries(p_limit int default 20, p_before_id bigint default null)` | visible entries, newest first; pass the last id for the next page | [guestbook.ts](../src/lib/guestbook.ts) |

**Notes:**

- `last_visit_at` in `get_visitor_stats` **excludes the caller**, so it's "the last time someone else
  was here".
- `you` only appears for the caller's own random ID, which can't be guessed.
- `sign_guestbook` strips control characters, collapses whitespace, requires a tracked visitor, and
  allows **one entry per visitor per 10 minutes**. It raises `guestbook_unknown_visitor`,
  `guestbook_invalid_name`, `guestbook_invalid_message` or `guestbook_rate_limited`, which
  `signGuestbook()` maps to reasons.

---

## Set it up (step by step)

You need: a free Supabase account and about 10 minutes. Nothing below is required for the site to
run; it's required for the visitor log to show numbers.

### 1. Create the project

1. Go to <https://supabase.com/dashboard>, sign in, then **New project**.
2. Choose a name (e.g. `linh-portfolio`) and a region near most visitors.
3. Generate a **database password** and save it in your password manager. The site never needs it;
   the Supabase CLI does if you use option B below.
4. Wait for the project to finish provisioning.

### 2. Create the tables and functions (run the migrations)

Run the two files in `supabase/migrations/` **in order** (analytics first, then guestbook).

**Option A: SQL Editor (simplest)**

1. Dashboard → **SQL Editor** → **New query**.
2. Paste the whole of `20261116000000_visitor_analytics.sql`, then **Run**.
3. Repeat with `20261116000100_guestbook.sql`.

**Option B: Supabase CLI (repeatable, recommended once you have more migrations)**

```bash
npx supabase login                         # opens the browser; stores an access token locally
npx supabase init                          # creates supabase/config.toml; keeps supabase/migrations/
npx supabase link --project-ref <ref>      # <ref> = the id in your dashboard URL; asks for the DB password
npx supabase db push                       # applies migrations that haven't run yet
```

Then check **Project Settings → Data API → Exposed schemas**: it should be `public` (and
`graphql_public`). **Do not add `private`.**

### 3. Get the two public values

Find them under **Project Settings → API Keys** and **Data API**; the dashboard's **Connect** button
also shows them.

| Value | Looks like | Env variable |
|---|---|---|
| Project URL | `https://<ref>.supabase.co` | `VITE_SUPABASE_URL` |
| Publishable key | `sb_publishable_…` | `VITE_SUPABASE_PUBLISHABLE_KEY` |

On an older project with only legacy keys, the **`anon` public** key works as the publishable key.

### 4. Configure your machine

```bash
cp .env.example .env.local      # Windows PowerShell: Copy-Item .env.example .env.local
```

Fill in the two values. `.env.local` is git-ignored (`*.local` and `.env.*` in `.gitignore`).

To see your own dev visits counted, set `VITE_ANALYTICS_TRACK_IN_DEV=true`. It's off by default so
local testing doesn't skew the stats.

### 5. Check it works

1. `npm run dev`, open `http://localhost:8080/?mode=2d`, and wait ~5 s (the first report waits for the browser to be idle).
2. Open **Terminal** and type `who_was_here`. With tracking on in dev, you'll see `1 visitor, 1 visit` and `you  visitor #1`.
3. Refresh and run it again: still 1 visit.
4. In the dashboard: **Table Editor** → schema dropdown → `private` → `sessions`. Your row's `page_loads` went up.

### Credentials: public vs private

| Credential | Public? | Where it goes |
|---|---|---|
| Project URL | **Public** | `VITE_SUPABASE_URL` (ends up in the JS bundle) |
| Publishable key `sb_publishable_…` (or legacy `anon`) | **Public** by design. It only grants what the migrations grant to `anon`. | `VITE_SUPABASE_PUBLISHABLE_KEY` |
| Secret key `sb_secret_…` (or legacy `service_role`) | **PRIVATE.** It bypasses RLS and grants. | Nowhere in this project. The site doesn't need it. The build refuses to run if it appears in a `VITE_` variable. |
| Database password / connection string | **PRIVATE** | Your password manager; only the CLI asks for it |
| Supabase access token (`supabase login`) | **PRIVATE** | Stored by the CLI on your machine; never in the repo |

**Rule:** every `VITE_*` variable is copied verbatim into the public JavaScript. If a value must
stay secret, it can't be a `VITE_` variable.

If a secret key ever leaks, roll it in **Project Settings → API Keys** and check the tables.

---

## Deployment

Vite **inlines** `VITE_*` values into the bundle **at build time**. So the variables must be set
wherever `npm run build` runs, and changing them means rebuilding. They're not read at runtime.

The hosting target is still undecided ([UNKNOWN.md](UNKNOWN.md#deployment-target)). Pick the row that matches:

| How you deploy | Where to set `VITE_SUPABASE_URL` + `VITE_SUPABASE_PUBLISHABLE_KEY` |
|---|---|
| Build on your machine, upload `dist/` (e.g. `npx gh-pages -d dist`) | `.env.local` (or `.env.production.local`) on that machine |
| GitHub Actions → GitHub Pages | Repo **Settings → Secrets and variables → Actions → Variables**, then in the build step: `env: { VITE_SUPABASE_URL: ${{ vars.VITE_SUPABASE_URL }}, VITE_SUPABASE_PUBLISHABLE_KEY: ${{ vars.VITE_SUPABASE_PUBLISHABLE_KEY }} }` |
| Vercel / Netlify / Cloudflare Pages | Project settings → Environment variables (Production), then redeploy |

These values are public, so Actions *Variables* are fine; *Secrets* also work.

**Do not set `VITE_ANALYTICS_TRACK_IN_DEV` in production.** Production builds track regardless.

**After deploying:** open the live site in a normal (non-incognito) window with no Do Not Track,
wait a few seconds, and run `who_was_here`. If the log says "couldn't reach the visitor log",
see [Troubleshooting](#troubleshooting).

**Free-tier note:** Supabase may pause free projects after a period without activity (check their
current policy). A paused project makes `who_was_here` report an error; the rest of the site is
unaffected. Restore it from the dashboard.

---

## How failures are handled

Tracking can never stop the portfolio from loading:

- it starts **after** React renders;
- the first request waits for `requestIdleCallback`;
- supabase-js is a separate lazy chunk (~60 kB gzip) loaded only when needed;
- every call goes through `callRpc()` ([rpc.ts](../src/lib/supabase/rpc.ts)), which has an 8 s timeout and **never throws**.

| Situation | Tracking | `who_was_here` shows |
|---|---|---|
| No env vars | off, no network requests | "the visitor log isn't connected on this build." |
| Offline / DNS / CORS / chunk failed | silently skipped | "couldn't reach the visitor log (offline?)" |
| Server slower than 8 s | skipped | "didn't answer in time" |
| Database error | skipped (status `failed`) | "returned an error" |
| Unexpected response shape | n/a | "returned an error" (never shows half-parsed numbers) |
| Empty database | n/a | "the log is empty: no visits recorded yet." |
| Visitor not counted (DNT, dev, blocked storage, failed) | n/a | the stats, plus `you  not counted (reason)` |

The supabase-js behaviours these rows rely on were checked against v2.119: a fetch failure returns
`status: 0`; an aborted request returns `status: 0` with the signal aborted; a raised database
exception returns HTTP 400 with the exception text as `error.message`.

---

## Operating it

Run these in **SQL Editor** (they run as the owner, so they can see `private`):

```sql
-- Latest visits
select s.started_at, s.last_seen_at, s.page_loads, s.visitor_id
from private.sessions s order by s.started_at desc limit 50;

-- The same numbers the terminal shows
select public.get_visitor_stats();

-- Hide a guestbook entry (moderation)
update private.guestbook_entries set is_hidden = true where id = 123;

-- Review guestbook entries before they appear (switch to approve-first)
alter table private.guestbook_entries alter column is_hidden set default true;

-- Start the counters over (irreversible)
truncate private.sessions, private.visitors cascade;

-- Keep only the last 13 months of sessions (optional retention)
delete from private.sessions where started_at < now() - interval '13 months';
```

---

## Extending it

The pieces are layered so new features reuse them:

```text
callRpc()            src/lib/supabase/rpc.ts        timeout, never throws, failure reasons
getSupabase()        src/lib/supabase/client.ts     lazy client, null when unconfigured
identity / tracker   src/lib/analytics/             IDs, sessions, page-load reporting, opt-outs
stats / guestbook    src/lib/analytics/stats.ts, src/lib/guestbook.ts   typed, validated API
terminal followUp    commands.ts → TerminalApp      async command output
```

**Recipe for a new analytics feature** (e.g. "which desktop apps get opened"):

1. **Add a migration** `supabase/migrations/<timestamp>_<name>.sql`:
   - a table in `private` with RLS enabled;
   - a `public` `SECURITY DEFINER` function with `set search_path = ''` that validates its input;
   - `revoke all … from public, anon, authenticated` followed by `grant execute … to anon, authenticated`.

   Never change an already-applied migration; add a new one.
2. **Add a typed wrapper** in `src/lib/analytics/` that calls `callRpc()` and validates the response.
3. **Add unit tests** with `callRpc` mocked (pattern: `src/test/analytics/stats.test.ts`).
4. **Use it.** For terminal output, return `{ lines: [loading], followUp }` from a command.

Other next steps:

- **Guestbook UI:** a desktop app or `guestbook` / `sign` terminal commands using `listGuestbookEntries()` and `signGuestbook()`.
- **Charts:** use `get_daily_visits(30)`. `recharts` is already installed.
- **Daily rollup** (only if volume demands): a `private.daily_analytics(day, visitors, visits)` table filled nightly by `pg_cron` from `sessions`; point `daily_visits()` at it for past days.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `who_was_here` says "isn't connected" | env vars missing in *this build* | set both `VITE_` variables where the build runs, rebuild |
| "couldn't reach the visitor log" | wrong URL, project paused, offline, an ad blocker | check the URL in `.env.local` and the dashboard status; try without extensions |
| "returned an error" | migrations not run, or a different project | run both migrations; the DevTools Network tab → `rpc/get_visitor_stats` shows the message (`Could not find the function …` = migrations missing) |
| Your visit isn't counted | dev build, DNT/GPC on, incognito with storage blocked | the terminal says which; set `VITE_ANALYTICS_TRACK_IN_DEV=true` for dev |
| `npm run dev` throws "looks like a secret Supabase key" | a secret key in a `VITE_` variable | replace it with the publishable key; roll the secret key if it was ever committed or deployed |
| Counts jump unexpectedly | scripted calls (see the limitation above) | inspect `private.sessions` for bursts; see DEVELOPMENT_NOTES |

## Tests and verification

| What | Where |
|---|---|
| IDs, session timeout, refresh = same session, clock jumps, corrupt or blocked storage | `src/test/analytics/identity.test.ts` |
| Tracker: one report per load, reload reuses IDs, new visit after 30 idle min, opt-outs, mismatch recovery | `src/test/analytics/tracker.test.ts` |
| `callRpc` failure mapping (network, timeout, server message) | `src/test/analytics/rpc.test.ts` |
| Response validation, guestbook error mapping | `src/test/analytics/stats.test.ts` |
| Secret-key guard, config parsing | `src/test/analytics/config.test.ts` |
| Terminal output: ok, empty, unconfigured, errors, "you" | `src/test/retro/whoWasHere.test.ts` |
| Rendered terminal: loading line, then results; failure message | `src/test/retro/Desktop.test.tsx` |

Done once when this was built (2026-11-16), not part of `npm test`:

- **Real Postgres (PGlite).** Both migrations applied with `anon`/`authenticated` roles. 33 checks
  passed: privilege lockout, refresh idempotency, returning visitors, session-ownership refusal,
  daily buckets, the empty database, guestbook validation, rate limit, moderation and pagination.
- **End-to-end.** Chromium → supabase-js → a PostgREST-compatible shim over PGlite with the real
  migrations → terminal. Checked: first load = 1 visitor and 1 session; refresh = same session with
  `page_loads` 2; a second profile = 2 visitors; no cookies set; the terminal showed the real
  numbers; a GPC visitor wasn't recorded and was told why.
