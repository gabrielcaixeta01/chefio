-- ============================================================
-- Migration 00030: buckets versionados + limite de upload de vídeo (17/12/2026)
-- Execute APÓS 00029_thumbnails_por_pasta.sql
--
-- 1. BUCKETS. Até aqui os quatro buckets eram criados à mão no dashboard
--    (00008) e nada no repositório dizia o tamanho máximo nem os tipos
--    aceitos — um avatar podia ser qualquer arquivo, de qualquer tamanho.
--    Agora o bucket nasce da migration. Se já existe, só os LIMITES são
--    atualizados; `public` não é tocado, para não expor nem esconder nada
--    por engano num banco que já está em uso.
--
-- 2. UPLOAD DE VÍDEO. `upload_attempts` conta quantas vezes cada professor
--    pediu credencial de upload no Bunny (cada pedido cria um vídeo, e
--    armazenamento custa). A rota consulta e grava com service role.
-- ============================================================

-- ---- 1. buckets ---------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('thumbnails',  'thumbnails',  true,  5 * 1024 * 1024,
     array['image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  ('avatars',     'avatars',     true,  2 * 1024 * 1024,
     array['image/jpeg', 'image/png', 'image/webp', 'image/avif']),
  ('documents',   'documents',   false, 10 * 1024 * 1024,
     array['application/pdf', 'image/jpeg', 'image/png']),
  ('attachments', 'attachments', false, 50 * 1024 * 1024,
     null)
on conflict (id) do update
  set file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---- 2. tentativas de upload de vídeo -----------------------------------
create table if not exists public.upload_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_upload_attempts_user_recent
  on public.upload_attempts (user_id, created_at desc);

-- RLS ligada e sem nenhuma policy: ninguém lê nem escreve pelo PostgREST,
-- só o service role (que ignora RLS).
alter table public.upload_attempts enable row level security;
revoke all on public.upload_attempts from anon, authenticated;
