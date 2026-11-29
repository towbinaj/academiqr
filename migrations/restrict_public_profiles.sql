-- Restrict who can read profiles.
--
-- Before: every profile row (all columns) could be read by anyone with the public anon key,
-- including accounts that have never published a collection.
-- After:  a profile is readable by its owner, and by everyone only if it owns at least one
--         collection that isn't private (the public page / og.php need the owner's name,
--         photo and social links). A username_available() function replaces the direct
--         "is this username taken?" lookup, which would otherwise miss hidden profiles.
--
-- Run in the Supabase dashboard → SQL Editor. Safe to re-run.

-- 0. (Optional) see the current policies first:
-- select policyname, cmd, roles, qual from pg_policies where schemaname = 'public' and tablename = 'profiles';

-- 1. Username availability check (bypasses RLS, returns only true/false)
create or replace function public.username_available(name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (select 1 from public.profiles where username = lower(trim(name)));
$$;

grant execute on function public.username_available(text) to anon, authenticated;

-- 2. Replace the SELECT policies on profiles (INSERT/UPDATE/DELETE policies are left alone)
alter table public.profiles enable row level security;

do $$
declare p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'profiles' and cmd = 'SELECT'
  loop
    execute format('drop policy %I on public.profiles', p.policyname);
  end loop;
end $$;

create policy "Profiles: owner can read own"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

create policy "Profiles: readable when they publish a collection"
  on public.profiles for select
  to anon, authenticated
  using (
    exists (
      select 1 from public.link_lists l
      where l.owner_id = profiles.id
        and coalesce(l.visibility, 'public') <> 'private'
    )
  );

-- 3. Check: any policy still listed here with cmd = 'ALL' and qual = 'true' would keep
--    every profile readable — review it if present.
-- select policyname, cmd, roles, qual from pg_policies where schemaname = 'public' and tablename = 'profiles';

-- Rollback (restores open reads):
-- create policy "Profiles: public read" on public.profiles for select to anon, authenticated using (true);
