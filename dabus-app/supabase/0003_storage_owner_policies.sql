-- Photo files follow the same rules as posts: editors can only add, replace or
-- remove their OWN photo files; the admin can touch any of them.
--
-- Run this once in the Supabase SQL editor AFTER 0002_roles_and_trash.sql
-- (Dashboard -> SQL Editor -> New query -> paste -> Run). Safe to re-run.
--
-- Why: 0001 let any editor update or delete any object in "post-images", so an
-- editor calling Supabase directly could swap or delete the photos on the
-- admin's posts, or on posts in Trash — bypassing what 0002 enforces for the
-- posts themselves.
--
-- Ownership is the first folder of the object path. /admin has always uploaded
-- to "<uploader's user id>/<random>.jpg", so every existing photo already sits
-- in its uploader's folder.
--
-- Side effect: when an editor removes a photo from ANOTHER editor's post, the
-- post saves fine but the old file stays in storage (the delete is refused
-- quietly). That's harmless clutter; the admin can clear it from the dashboard.
-- Reading stays public — the "post-images: public read" policy is unchanged.

-- True when the caller may write this storage object: the admin always; an
-- editor only inside their own "<user id>/" folder.
create or replace function public.can_write_post_image(object_name text)
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select public.is_admin()
      or (public.is_editor() and (storage.foldername(object_name))[1] = auth.uid()::text);
$$;

drop policy if exists "post-images: editors upload" on storage.objects;
create policy "post-images: editors upload"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'post-images' and public.can_write_post_image(name));

drop policy if exists "post-images: editors update" on storage.objects;
create policy "post-images: editors update"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'post-images' and public.can_write_post_image(name))
  with check (bucket_id = 'post-images' and public.can_write_post_image(name));

drop policy if exists "post-images: editors delete" on storage.objects;
create policy "post-images: editors delete"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'post-images' and public.can_write_post_image(name));
