-- Storage upload rules (from the 2026-12 security scan report). Run in the Supabase SQL editor.
-- Safe to re-run.
--
-- * "Authenticated users can upload" let any signed-up user add files to ANOTHER user's folder.
--   The app always uploads to link-images/{own user id}/…, so uploads are now limited to that.
-- * "Users can upload assets" let signed-up users add files to the assets bucket (site logos).
--   The app never uploads there; the dashboard (service role) still can.
-- Reading files and the existing update/delete rules (already owner-only) are unchanged.

drop policy if exists "Authenticated users can upload" on storage.objects;
drop policy if exists "link-images: upload to own folder" on storage.objects;
create policy "link-images: upload to own folder"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'link-images' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can upload assets" on storage.objects;

-- Check: storage write rules and whether each one checks the user's own folder
select policyname, cmd,
       case when coalesce(qual, '') || coalesce(with_check, '') ilike '%auth.uid()%' then 'own folder only' else 'CHECK THIS' end as scope
  from pg_policies
  where schemaname = 'storage' and cmd <> 'SELECT'
  order by cmd, policyname;
