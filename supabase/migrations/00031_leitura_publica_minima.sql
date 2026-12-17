-- ============================================================
-- Migration 00031: leitura pública mínima de aulas e produtos de aula (17/12/2026)
-- Execute APÓS 00030_buckets_e_limite_de_upload.sql
--
-- Dois achados de severidade baixa da revisão de 17/12/2026:
--
-- 1. `lessons_free_preview_read` (00002) deixava QUALQUER um, até o visitante
--    anônimo, ler a linha inteira de uma aula de prévia — inclusive
--    `bunny_video_id` — e não olhava se o curso está publicado (prévia de
--    curso em rascunho ou arquivado ficava legível). A vitrine pública usa a
--    view `lessons_publicas` (00025) e nenhum código lê `lessons` como anônimo,
--    então a policy passa a valer só para quem está logado e só para curso
--    aprovado e não arquivado. A rota /api/bunny/signed-url, que lê a aula com
--    a sessão do usuário, continua funcionando para as prévias.
--
-- 2. `lesson_products_public_read` era `using (true)` para todos. Quem lê
--    esse vínculo é o painel do professor e o player do aluno, ambos logados.
-- ============================================================

alter policy "lessons_free_preview_read" on public.lessons
  to authenticated
  using (
    is_free_preview = true
    and exists (
      select 1 from public.courses c
      where c.id = lessons.course_id
        and c.status = 'approved'
        and c.archived_at is null
    )
  );

alter policy "lesson_products_public_read" on public.lesson_products
  to authenticated;
