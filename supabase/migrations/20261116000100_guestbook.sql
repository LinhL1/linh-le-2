-- Guestbook: short public messages, signed by a tracked visitor.
-- Depends on 20261116000000_visitor_analytics.sql (private schema, private.visitors).
-- Docs: docs/BACKEND.md
--
-- Same security model as the analytics tables: the table is private, the browser can only call
-- the two functions below. No email or IP is stored; `name` is whatever the visitor types.
-- Moderation: set `is_hidden = true` on a row (Supabase Table Editor → private.guestbook_entries)
-- and it disappears from the public list. To review entries *before* they appear, change the
-- column default to true.

create table private.guestbook_entries (
  id         bigint generated always as identity primary key,
  visitor_id uuid references private.visitors (id) on delete set null,
  name       text not null,
  message    text not null,
  created_at timestamptz not null default now(),
  is_hidden  boolean not null default false,
  constraint guestbook_name_length    check (char_length(name) between 1 and 40),
  constraint guestbook_message_length check (char_length(message) between 1 and 280)
);

comment on table private.guestbook_entries is
  'Public guestbook. Set is_hidden = true to remove an entry from the public list.';

create index guestbook_visible_recent_idx on private.guestbook_entries (id desc) where not is_hidden;
create index guestbook_visitor_recent_idx on private.guestbook_entries (visitor_id, created_at desc);

alter table private.guestbook_entries enable row level security;
revoke all on private.guestbook_entries from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- public.sign_guestbook
-- ---------------------------------------------------------------------------------------------
-- Errors are raised with machine-readable messages the client maps to friendly text:
--   guestbook_unknown_visitor  the visitor ID has never been tracked
--   guestbook_invalid_name     empty or longer than 40 characters after cleanup
--   guestbook_invalid_message  empty or longer than 280 characters after cleanup
--   guestbook_rate_limited     this visitor signed less than 10 minutes ago

create or replace function public.sign_guestbook(p_visitor_id uuid, p_name text, p_message text)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  -- Strip control characters and collapse whitespace so entries stay one tidy line.
  v_name    text := btrim(regexp_replace(regexp_replace(coalesce(p_name, ''),    '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  v_message text := btrim(regexp_replace(regexp_replace(coalesce(p_message, ''), '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g'));
  v_entry   private.guestbook_entries;
begin
  if p_visitor_id is null
     or not exists (select 1 from private.visitors v where v.id = p_visitor_id) then
    raise exception 'guestbook_unknown_visitor' using errcode = '22023';
  end if;

  if char_length(v_name) not between 1 and 40 then
    raise exception 'guestbook_invalid_name' using errcode = '22023';
  end if;

  if char_length(v_message) not between 1 and 280 then
    raise exception 'guestbook_invalid_message' using errcode = '22023';
  end if;

  if exists (
    select 1 from private.guestbook_entries g
     where g.visitor_id = p_visitor_id
       and g.created_at > now() - interval '10 minutes'
  ) then
    raise exception 'guestbook_rate_limited' using errcode = 'P0001';
  end if;

  insert into private.guestbook_entries (visitor_id, name, message)
  values (p_visitor_id, v_name, v_message)
  returning * into v_entry;

  return json_build_object(
    'id', v_entry.id, 'name', v_entry.name, 'message', v_entry.message, 'created_at', v_entry.created_at
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- public.get_guestbook_entries: newest first, keyset-paginated with p_before_id
-- ---------------------------------------------------------------------------------------------

create or replace function public.get_guestbook_entries(p_limit integer default 20, p_before_id bigint default null)
returns table (id bigint, name text, message text, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select g.id, g.name, g.message, g.created_at
    from private.guestbook_entries g
   where not g.is_hidden
     and (p_before_id is null or g.id < p_before_id)
   order by g.id desc
   limit least(greatest(coalesce(p_limit, 20), 1), 100);
$$;

revoke all on function public.sign_guestbook(uuid, text, text)          from public, anon, authenticated;
revoke all on function public.get_guestbook_entries(integer, bigint)    from public, anon, authenticated;
grant execute on function public.sign_guestbook(uuid, text, text)       to anon, authenticated;
grant execute on function public.get_guestbook_entries(integer, bigint) to anon, authenticated;
