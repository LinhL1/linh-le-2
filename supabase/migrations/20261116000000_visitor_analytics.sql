-- Visitor analytics: first-party, cookieless, no IP addresses.
-- Docs: docs/BACKEND.md
--
-- Security model
--   * Tables live in the `private` schema, which the Supabase Data API does not expose and which
--     the browser roles (`anon`, `authenticated`) cannot even USE. RLS is enabled on every table
--     with no policies as a second lock: direct reads/writes are impossible from the browser.
--   * The browser can only call the `public` functions below. They are SECURITY DEFINER (they run
--     as the function owner, so they can touch `private`), take only random IDs, validate input,
--     and return aggregates. `search_path = ''` stops search-path hijacking: every name is
--     schema-qualified.
--   * Timestamps always come from the database clock (`now()`), never from the visitor's device.
--
-- Definitions
--   visitor = one browser profile, identified by a random UUID kept in localStorage.
--   visit   = one session: activity with no gap longer than 30 minutes (enforced client-side in
--             src/lib/analytics/identity.ts, SESSION_TIMEOUT_MS). Refreshes reuse the session.
--   day     = a UTC calendar day.

create schema if not exists private;
revoke all on schema private from public;
revoke all on schema private from anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table private.visitors (
  id            uuid primary key,                       -- random, generated in the browser
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  constraint visitors_seen_order check (last_seen_at >= first_seen_at)
);

comment on table private.visitors is
  'One row per browser profile. Holds no IP, user agent or other personal data.';

create table private.sessions (
  id           uuid primary key,                        -- random, generated in the browser
  visitor_id   uuid not null references private.visitors (id) on delete cascade,
  started_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  page_loads   integer not null default 1,
  constraint sessions_seen_order check (last_seen_at >= started_at),
  constraint sessions_page_loads_positive check (page_loads > 0)
);

comment on table private.sessions is
  'One row per visit (browsing session). A refresh bumps page_loads; it never adds a row.';

create index sessions_started_at_idx on private.sessions (started_at);
create index sessions_visitor_id_idx on private.sessions (visitor_id);
create index visitors_first_seen_at_idx on private.visitors (first_seen_at);

alter table private.visitors enable row level security;
alter table private.sessions enable row level security;
-- No policies on purpose: nobody but the table owner (and therefore the functions) gets rows.

revoke all on all tables in schema private from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Internal helper: visits per UTC day (the single definition of "a day's numbers")
-- ---------------------------------------------------------------------------------------------

create or replace function private.daily_visits(p_days integer)
returns table (day date, visitors bigint, visits bigint)
language sql
stable
set search_path = ''
as $$
  with days as (
    select d::date as day
    from generate_series(
      ((now() at time zone 'UTC')::date - (least(greatest(coalesce(p_days, 7), 1), 366) - 1))::timestamp,
      (now() at time zone 'UTC')::date::timestamp,
      interval '1 day'
    ) as d
  )
  select
    days.day,
    count(distinct s.visitor_id) as visitors,
    count(s.id)                  as visits
  from days
  left join private.sessions s
    on  s.started_at >= (days.day::timestamp at time zone 'UTC')
    and s.started_at <  ((days.day + 1)::timestamp at time zone 'UTC')
  group by days.day
  order by days.day;
$$;

revoke all on function private.daily_visits(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- public.track_visit: record a page load
-- ---------------------------------------------------------------------------------------------
-- Idempotent per session: calling it again with the same IDs (a refresh, a second tab) only
-- updates last_seen_at and page_loads. A new visit is counted only when the browser sends a
-- session ID the database has not seen before.

create or replace function public.track_visit(p_visitor_id uuid, p_session_id uuid)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_new_visitor boolean;
  v_new_session boolean;
begin
  if p_visitor_id is null or p_session_id is null then
    raise exception 'analytics_invalid_ids' using errcode = '22023';
  end if;

  insert into private.visitors (id) values (p_visitor_id)
  on conflict (id) do nothing;
  v_new_visitor := found;

  if not v_new_visitor then
    update private.visitors set last_seen_at = now() where id = p_visitor_id;
  end if;

  insert into private.sessions (id, visitor_id) values (p_session_id, p_visitor_id)
  on conflict (id) do nothing;
  v_new_session := found;

  if not v_new_session then
    update private.sessions
       set last_seen_at = now(),
           page_loads   = page_loads + 1
     where id = p_session_id
       and visitor_id = p_visitor_id;
    if not found then
      -- The session exists but belongs to another visitor: refuse rather than merge.
      raise exception 'analytics_session_mismatch' using errcode = '22023';
    end if;
  end if;

  return json_build_object('new_visitor', v_new_visitor, 'new_session', v_new_session);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- public.get_visitor_stats: safe aggregates for the terminal (`who_was_here`)
-- ---------------------------------------------------------------------------------------------
-- Only counts and timestamps. `p_visitor_id` (optional) adds a "you" block for the caller's own
-- random ID; since IDs are unguessable UUIDs, this cannot be used to look up anyone else.

create or replace function public.get_visitor_stats(p_visitor_id uuid default null)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  with today as (
    select visitors, visits from private.daily_visits(1)
  ),
  day_start as (
    select ((now() at time zone 'UTC')::date::timestamp at time zone 'UTC') as starts_at
  )
  select json_build_object(
    'total_visitors',     (select count(*) from private.visitors),
    'total_visits',       (select count(*) from private.sessions),
    'visitors_today',     (select visitors from today),
    'visits_today',       (select visits from today),
    'new_visitors_today', (select count(*) from private.visitors v, day_start
                            where v.first_seen_at >= day_start.starts_at),
    'first_visit_at',     (select min(first_seen_at) from private.visitors),
    'last_visit_at',      (select max(last_seen_at) from private.visitors
                            where p_visitor_id is null or id <> p_visitor_id),
    'day_starts_at',      (select starts_at from day_start),
    'daily',              (select coalesce(json_agg(json_build_object(
                                     'day', d.day, 'visitors', d.visitors, 'visits', d.visits)
                                   order by d.day), '[]'::json)
                             from private.daily_visits(7) d),
    'you',                (select json_build_object(
                                     'visitor_number', (select count(*) from private.visitors w
                                                         where w.first_seen_at <= v.first_seen_at),
                                     'visits',         (select count(*) from private.sessions s
                                                         where s.visitor_id = v.id),
                                     'first_visit_at', v.first_seen_at)
                             from private.visitors v
                            where v.id = p_visitor_id),
    'generated_at',       now()
  );
$$;

-- ---------------------------------------------------------------------------------------------
-- public.get_daily_visits: a longer daily series, for future charts
-- ---------------------------------------------------------------------------------------------

create or replace function public.get_daily_visits(p_days integer default 30)
returns table (day date, visitors bigint, visits bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select d.day, d.visitors, d.visits from private.daily_visits(p_days) d;
$$;

-- ---------------------------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------------------------
-- Postgres lets PUBLIC execute new functions by default, so start from nothing and grant exactly
-- what the browser needs.

revoke all on function public.track_visit(uuid, uuid)     from public, anon, authenticated;
revoke all on function public.get_visitor_stats(uuid)     from public, anon, authenticated;
revoke all on function public.get_daily_visits(integer)   from public, anon, authenticated;

grant execute on function public.track_visit(uuid, uuid)   to anon, authenticated;
grant execute on function public.get_visitor_stats(uuid)   to anon, authenticated;
grant execute on function public.get_daily_visits(integer) to anon, authenticated;
