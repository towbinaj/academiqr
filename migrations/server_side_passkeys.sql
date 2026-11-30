-- Real passkey protection.
--
-- Before: the passkey was stored in link_lists.passkey_hash, which every visitor could read, and
-- the links of a passkey collection could be read straight from link_items — the prompt only
-- hid them in the browser.
-- After:
--   * passkeys live in link_list_secrets, readable only by the collection's owner;
--   * links of passkey (and private) collections can't be read by visitors directly;
--   * the public page gets links through collection_links(list, code), which checks the code on
--     the server (and also resolves library titles/images, even from your private collections);
--   * a trigger moves any passkey written to link_lists.passkey_hash into link_list_secrets, so
--     the app keeps saving passkeys the same way and the column always stays empty.
--
-- Run in the Supabase dashboard → SQL Editor AFTER the matching app update is live.
-- Safe to re-run.

-- 1. Owner-only table for passkeys
create table if not exists public.link_list_secrets (
  list_id uuid primary key references public.link_lists(id) on delete cascade deferrable initially deferred,
  passkey text not null,
  updated_at timestamptz not null default now()
);
alter table public.link_list_secrets enable row level security;
drop policy if exists "link_list_secrets: owner only" on public.link_list_secrets;
create policy "link_list_secrets: owner only"
  on public.link_list_secrets for all
  to authenticated
  using (exists (select 1 from public.link_lists l where l.id = list_id and l.owner_id = auth.uid()))
  with check (exists (select 1 from public.link_lists l where l.id = list_id and l.owner_id = auth.uid()));

-- 2. Keep link_lists.passkey_hash empty: move anything written there into link_list_secrets
create or replace function public.link_lists_move_passkey()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.passkey_hash is not null and btrim(new.passkey_hash) <> '' then
    insert into public.link_list_secrets (list_id, passkey)
      values (new.id, btrim(new.passkey_hash))
      on conflict (list_id) do update set passkey = excluded.passkey, updated_at = now();
    new.visibility := 'passkey';
  elsif coalesce(new.visibility, 'public') <> 'passkey' then
    delete from public.link_list_secrets where list_id = new.id;
  end if;
  new.passkey_hash := null;
  return new;
end $$;

drop trigger if exists link_lists_move_passkey on public.link_lists;
create trigger link_lists_move_passkey
  before insert or update on public.link_lists
  for each row execute function public.link_lists_move_passkey();

-- move existing passkeys (the trigger does the work)
update public.link_lists set passkey_hash = passkey_hash where passkey_hash is not null;

-- 3. Links: owners read their own; visitors only read links of public collections
alter table public.link_items enable row level security;
do $$
declare p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'link_items' and cmd = 'SELECT'
  loop
    execute format('drop policy %I on public.link_items', p.policyname);
  end loop;
end $$;

create policy "link_items: owner reads own"
  on public.link_items for select
  to authenticated
  using (exists (select 1 from public.link_lists l where l.id = link_items.list_id and l.owner_id = auth.uid()));

create policy "link_items: anyone reads links of public collections"
  on public.link_items for select
  to anon, authenticated
  using (exists (
    select 1 from public.link_lists l
    where l.id = link_items.list_id and coalesce(l.visibility, 'public') = 'public'
  ));

-- 4. Links for the public page, with the passkey checked on the server
create or replace function public.collection_links(p_list_id uuid, p_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  l record;
  secret text;
begin
  select id, owner_id, visibility into l from public.link_lists where id = p_list_id;
  if not found or (coalesce(l.visibility, 'public') = 'private' and l.owner_id is distinct from auth.uid()) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  select passkey into secret from public.link_list_secrets where list_id = p_list_id;
  if secret is not null and l.owner_id is distinct from auth.uid()
     and (p_code is null or btrim(p_code) <> btrim(secret)) then
    perform pg_sleep(0.5); -- slows down guessing
    raise exception 'passkey_invalid' using errcode = '28P01';
  end if;

  return coalesce((
    select jsonb_agg(
      to_jsonb(i) || case when s.id is not null then jsonb_build_object(
        '_resolved_title', s.title,
        '_resolved_image_url', s.image_url,
        '_resolved_image_position', s.image_position,
        '_resolved_image_scale', s.image_scale) else '{}'::jsonb end
      order by i.order_index)
    from public.link_items i
    left join public.link_items s on s.id = i.source_link_id and i.use_library_defaults
    where i.list_id = p_list_id and coalesce(i.is_active, true)
  ), '[]'::jsonb);
end $$;

grant execute on function public.collection_links(uuid, text) to anon, authenticated;

-- 5. Analytics: the click rule must not depend on visitors reading link_items (they can't for
--    passkey collections any more), so check link ↔ collection in a helper
create or replace function public.link_belongs_to_list(p_link uuid, p_list uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.link_items where id = p_link and list_id = p_list);
$$;
grant execute on function public.link_belongs_to_list(uuid, uuid) to anon, authenticated;

drop policy if exists "link_clicks: record clicks on a visible collection's links" on public.link_clicks;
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
    and (link_clicks.link_id is null or public.link_belongs_to_list(link_clicks.link_id, link_clicks.list_id))
  );

-- 6. Check
select tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public' and tablename in ('link_items', 'link_list_secrets', 'link_clicks')
order by tablename, cmd;
