-- Security fixes from the 2026-12 security scan. Run in the Supabase SQL editor. Safe to re-run.
--
--  1. Passkey trigger: another user could remove or replace the passkey on YOUR collection with
--     INSERT … ON CONFLICT DO NOTHING (the BEFORE INSERT trigger touched the secret before the
--     duplicate-id check). Now the trigger refuses existing ids, id changes, and other owners.
--  2. collection_links(): no more pg_sleep (it could tie up database connections); wrong codes are
--     counted per collection + visitor and refused after 10 in 10 minutes; library titles/images
--     only come from the SAME owner's links; only the columns the page needs are returned.
--  3. Hidden links (is_active = false) of public collections are no longer readable by visitors.
--  4. Usernames: once set they can't be changed through the API; format enforced; no case twins.
--  5. Storage bucket link-images: images only, max 5 MB.
--  6. Internal rate-limit helper functions are not callable by visitors.
-- The final SELECTs print a short report — please paste it back for checking.

-- 1. Passkey trigger -------------------------------------------------------------------------
create or replace function public.link_lists_move_passkey()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if tg_op = 'INSERT' and exists (select 1 from public.link_lists where id = new.id) then
    raise exception 'duplicate key value violates unique constraint "link_lists_pkey"' using errcode = '23505';
  end if;
  if tg_op = 'UPDATE' and new.id is distinct from old.id then
    raise exception 'link_lists.id cannot change' using errcode = '42501';
  end if;
  -- only the collection's owner (or the service role / SQL editor, where auth.uid() is null)
  if auth.uid() is not null and new.owner_id is distinct from auth.uid() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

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
end $fn$;

-- 2. collection_links ------------------------------------------------------------------------
create table if not exists public.passkey_failures (
  list_id uuid not null,
  client text not null,          -- md5 of the visitor's IP (no raw IPs stored)
  at timestamptz not null default now()
);
create index if not exists passkey_failures_lookup on public.passkey_failures (list_id, client, at);
alter table public.passkey_failures enable row level security;   -- no policies: nobody reads it directly
revoke all on public.passkey_failures from anon, authenticated;

-- Wrong / missing codes are RETURNED as {"error": …} (not raised), so the failure count is kept.
drop function if exists public.collection_links(uuid, text);
create function public.collection_links(p_list_id uuid, p_code text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  l record;
  secret text;
  v_client text;
  fails int;
begin
  select id, owner_id, visibility into l from public.link_lists where id = p_list_id;
  if not found or (coalesce(l.visibility, 'public') = 'private' and l.owner_id is distinct from auth.uid()) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  select passkey into secret from public.link_list_secrets where list_id = p_list_id;
  if secret is not null and l.owner_id is distinct from auth.uid() then
    v_client := md5(coalesce(split_part(json_extract_path_text(current_setting('request.headers', true)::json, 'x-forwarded-for'), ',', 1), 'unknown'));
    perform pg_advisory_xact_lock(hashtext(p_list_id::text || v_client));  -- one check at a time per visitor
    select count(*) into fails from public.passkey_failures
      where list_id = p_list_id and passkey_failures.client = v_client and at > now() - interval '10 minutes';
    if fails >= 10 then
      return jsonb_build_object('error', 'passkey_locked');
    end if;
    if p_code is null or btrim(p_code) <> btrim(secret) then
      if p_code is not null then
        insert into public.passkey_failures (list_id, client) values (p_list_id, v_client);
        delete from public.passkey_failures where at < now() - interval '1 day';
      end if;
      return jsonb_build_object('error', 'passkey_invalid');
    end if;
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', i.id, 'url', i.url, 'title', i.title, 'image_url', i.image_url,
        'image_position', i.image_position, 'image_scale', i.image_scale,
        'order_index', i.order_index, 'is_active', i.is_active,
        'source_link_id', i.source_link_id, 'use_library_defaults', i.use_library_defaults,
        'custom_overrides', i.custom_overrides
      ) || case when s.id is not null then jsonb_build_object(
        '_resolved_title', s.title,
        '_resolved_image_url', s.image_url,
        '_resolved_image_position', s.image_position,
        '_resolved_image_scale', s.image_scale) else '{}'::jsonb end
      order by i.order_index)
    from public.link_items i
    left join public.link_items s
      on s.id = i.source_link_id and i.use_library_defaults
     and exists (select 1 from public.link_lists sl where sl.id = s.list_id and sl.owner_id = l.owner_id)
    where i.list_id = p_list_id and coalesce(i.is_active, true)
  ), '[]'::jsonb);
end $fn$;
grant execute on function public.collection_links(uuid, text) to anon, authenticated;

-- 3. Hidden links stay hidden ------------------------------------------------------------------
drop policy if exists "link_items: anyone reads links of public collections" on public.link_items;
create policy "link_items: anyone reads links of public collections"
  on public.link_items for select
  to anon, authenticated
  using (
    coalesce(link_items.is_active, true)
    and exists (
      select 1 from public.link_lists l
      where l.id = link_items.list_id and coalesce(l.visibility, 'public') = 'public'
    )
  );

-- 4. Usernames ---------------------------------------------------------------------------------
create or replace function public.profiles_lock_username()
returns trigger
language plpgsql
set search_path = public
as $fn$
begin
  if old.username is not null and new.username is distinct from old.username and auth.uid() is not null then
    raise exception 'username cannot be changed' using errcode = '42501';
  end if;
  return new;
end $fn$;
drop trigger if exists profiles_lock_username on public.profiles;
create trigger profiles_lock_username before update on public.profiles
  for each row execute function public.profiles_lock_username();

do $do$ begin
  alter table public.profiles add constraint profiles_username_format
    check (username is null or username ~ '^[a-z0-9-]{3,30}$') not valid;   -- new values only
exception when duplicate_object then null; end $do$;
do $do$ begin
  create unique index if not exists profiles_username_lower on public.profiles (lower(username));
exception when others then raise notice 'username case-insensitive index skipped: %', sqlerrm; end $do$;

-- 5. Storage: images only, 5 MB max -------------------------------------------------------------
update storage.buckets
  set allowed_mime_types = array['image/webp', 'image/jpeg', 'image/png', 'image/gif'],
      file_size_limit = 5242880
  where id = 'link-images';

-- 6. Internal helpers not callable by visitors --------------------------------------------------
do $do$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('is_rate_limited', 'cleanup_old_rate_limit_attempts')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $do$;

-- Report (paste back) ----------------------------------------------------------------------------
select 'policy' as kind, tablename as object, policyname as name, cmd as detail
  from pg_policies where schemaname = 'public' and tablename in ('link_lists', 'link_items', 'profiles')
union all
select 'storage policy', tablename, policyname, cmd || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
  from pg_policies where schemaname = 'storage'
union all
select 'table without RLS', c.relname, '', ''
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
union all
select 'bucket', id, coalesce(array_to_string(allowed_mime_types, ','), 'any type'), coalesce(file_size_limit::text, 'no limit')
  from storage.buckets
order by 1, 2, 3;
