-- ============================================================
-- Migration 00029: thumbnails só na pasta do dono (17/12/2026)
-- Execute APÓS 00028_lesson_progress_sem_burla.sql
--
-- As policies de thumbnails (00008) liberavam INSERT/UPDATE/DELETE para
-- qualquer professor em qualquer caminho: um professor podia trocar ou apagar
-- a capa de outro no catálogo público. O app já grava em
-- `<teacher_id>/<timestamp>.<ext>` (components/courses/CourseForm.tsx), então
-- basta exigir que a primeira pasta seja o uid — como já é em avatars e
-- documents. Admin continua podendo tudo.
-- ============================================================

drop policy if exists "thumbnails_teacher_upload" on storage.objects;
create policy "thumbnails_teacher_upload" on storage.objects
  for insert with check (
    bucket_id = 'thumbnails'
    and (
      public.get_my_role() = 'admin'
      or (public.get_my_role() = 'teacher'
          and (storage.foldername(name))[1] = (select auth.uid())::text)
    )
  );

drop policy if exists "thumbnails_teacher_update" on storage.objects;
create policy "thumbnails_teacher_update" on storage.objects
  for update using (
    bucket_id = 'thumbnails'
    and (
      public.get_my_role() = 'admin'
      or (public.get_my_role() = 'teacher'
          and (storage.foldername(name))[1] = (select auth.uid())::text)
    )
  );

drop policy if exists "thumbnails_teacher_delete" on storage.objects;
create policy "thumbnails_teacher_delete" on storage.objects
  for delete using (
    bucket_id = 'thumbnails'
    and (
      public.get_my_role() = 'admin'
      or (public.get_my_role() = 'teacher'
          and (storage.foldername(name))[1] = (select auth.uid())::text)
    )
  );
