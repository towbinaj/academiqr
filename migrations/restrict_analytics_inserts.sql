-- Analytics integrity: only record views/clicks that match a real, visible collection.
--
-- The public page records page views and link clicks with the public anon key. Without a check,
-- anyone could insert rows claiming any owner_id / list_id — e.g. inflating or polluting another
-- user's analytics, or attributing clicks to links from a different collection.
-- After this, an insert is accepted only when:
--   * list_id is a collection that isn't private, and owner_id is that collection's real owner;
--   * for link clicks, link_id (when set) is a link in that same collection.
-- Reading analytics is unchanged (only the owner can read; verified: anonymous reads return nothing).
--
-- Run in the Supabase dashboard → SQL Editor. Safe to re-run.

-- 0. (Optional) see the current policies first:
-- select tablename, policyname, cmd, roles, qual, with_check from pg_policies
-- where schemaname = 'public' and tablename in ('page_views', 'link_clicks');

alter table public.page_views enable row level security;
alter table public.link_clicks enable row level security;

-- 1. Replace the INSERT policies (SELECT/UPDATE/DELETE policies are left alone)
do $$
declare p record;
begin
  for p in
    select tablename, policyname from pg_policies
    where schemaname = 'public' and tablename in ('page_views', 'link_clicks') and cmd = 'INSERT'
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

create policy "page_views: record views of a visible collection"
  on public.page_views for insert
  to anon, authenticated
  with check (
    exists (
      select 1 from public.link_lists l
      where l.id = page_views.list_id
        and l.owner_id = page_views.owner_id
        and coalesce(l.visibility, 'public') <> 'private'
    )
  );

create policy "link_clicks: record clicks on a visible collection's links"
  on public.link_clicks for insert
  to anon, authenticated
  with check (
    exists (
      select 1 from public.link_lists l
      where l.id = link_clicks.list_id
        and l.owner_id = link_clicks.owner_id
        and coalesce(l.visibility, 'public') <> 'private'
    )
    and (
      link_clicks.link_id is null
      or exists (
        select 1 from public.link_items i
        where i.id = link_clicks.link_id and i.list_id = link_clicks.list_id
      )
    )
  );

-- 2. Show the resulting policies
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename in ('page_views', 'link_clicks')
order by tablename, cmd;

-- Rollback (accept any insert again):
-- create policy "page_views: open insert" on public.page_views for insert to anon, authenticated with check (true);
-- create policy "link_clicks: open insert" on public.link_clicks for insert to anon, authenticated with check (true);
