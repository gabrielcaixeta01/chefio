-- ============================================================
-- Migration 00028: aluno não desfaz o próprio progresso (17/12/2026)
-- Execute APÓS 00027_revoke_execute_public.sql
--
-- O reembolso automático (decisão 2.1) decide pelo percentual de aulas com
-- `completed_at`. A policy `lesson_progress_student_own` era FOR ALL, então o
-- aluno podia, pelo PostgREST, apagar a linha ou zerar `completed_at` depois
-- de assistir o curso inteiro e pedir o dinheiro de volta dentro dos 7 dias.
--
-- Agora: o aluno lê, cria e atualiza a própria linha, mas
--   * não apaga (sem policy de DELETE);
--   * não consegue limpar nem alterar um `completed_at` já gravado (trigger).
-- A conclusão continua sendo gravada pela Server Action marcarAulaConcluida e
-- a posição do vídeo por /api/aulas/posicao — nenhuma das duas depende de
-- apagar ou limpar.
-- ============================================================

drop policy if exists "lesson_progress_student_own" on public.lesson_progress;
drop policy if exists "lesson_progress_student_read" on public.lesson_progress;
drop policy if exists "lesson_progress_student_insert" on public.lesson_progress;
drop policy if exists "lesson_progress_student_update" on public.lesson_progress;

create policy "lesson_progress_student_read" on public.lesson_progress
  for select using (student_id = (select auth.uid()));

create policy "lesson_progress_student_insert" on public.lesson_progress
  for insert with check (student_id = (select auth.uid()));

create policy "lesson_progress_student_update" on public.lesson_progress
  for update using (student_id = (select auth.uid()))
  with check (student_id = (select auth.uid()));

create or replace function public.guard_lesson_progress_completed()
returns trigger as $$
begin
  -- service_role / SQL Editor (sem uid) e admin passam.
  if auth.uid() is null or (select public.get_my_role()) = 'admin' then
    return new;
  end if;

  -- Conclusão é de mão única: o que já foi gravado não volta atrás.
  if old.completed_at is not null then
    new.completed_at := old.completed_at;
  end if;

  return new;
end;
$$ language plpgsql set search_path = public;

drop trigger if exists lesson_progress_guard_completed on public.lesson_progress;
create trigger lesson_progress_guard_completed
  before update on public.lesson_progress
  for each row execute function public.guard_lesson_progress_completed();
