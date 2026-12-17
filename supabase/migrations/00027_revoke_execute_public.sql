-- ============================================================
-- Migration 00027: fecha EXECUTE das RPCs para PUBLIC (17/12/2026)
-- Execute APÓS 00026_status_do_video.sql
--
-- As migrations 00016, 00021 e 00022 revogaram EXECUTE só de `anon` e
-- `authenticated`. Como a 00012 já documentou, os dois herdam de PUBLIC, e
-- revogar deles não remove o grant de PUBLIC — a função continuava
-- chamável por /rest/v1/rpc com a anon key (que é pública).
--
-- Nenhuma dessas funções valida auth.uid() por dentro:
--   anonymize_account       -> apagaria os dados de qualquer UUID
--   confirm_product_order   -> marcaria pedido como pago e baixaria estoque
--   process_refund          -> lançaria estorno e clawback
--   resolve_product_return  -> idem, para produtos
--   create_pending_order    -> criaria pedido para qualquer aluno
--   redeem_coupon           -> queimaria cupons
--
-- Só as rotas (service_role) chamam essas. Verificação depois de aplicar:
--   select p.proname,
--          has_function_privilege('anon', p.oid, 'execute') as anon,
--          has_function_privilege('authenticated', p.oid, 'execute') as auth
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   where n.nspname = 'public' and p.prosecdef order by 1;
-- ============================================================

-- 1. Só service_role.
revoke execute on function public.anonymize_account(uuid)                          from public, anon, authenticated;
revoke execute on function public.process_refund(uuid, numeric, boolean, text)     from public, anon, authenticated;
revoke execute on function public.redeem_coupon(uuid)                              from public, anon, authenticated;
revoke execute on function public.create_pending_order(uuid, jsonb, text, numeric, integer) from public, anon, authenticated;
revoke execute on function public.confirm_product_order(uuid, text, jsonb)         from public, anon, authenticated;
revoke execute on function public.resolve_product_return(uuid, boolean, numeric, text) from public, anon, authenticated;

grant execute on function public.anonymize_account(uuid)                          to service_role;
grant execute on function public.process_refund(uuid, numeric, boolean, text)     to service_role;
grant execute on function public.redeem_coupon(uuid)                              to service_role;
grant execute on function public.create_pending_order(uuid, jsonb, text, numeric, integer) to service_role;
grant execute on function public.confirm_product_order(uuid, text, jsonb)         to service_role;
grant execute on function public.resolve_product_return(uuid, boolean, numeric, text) to service_role;

-- 2. Usuário logado (usam auth.uid() por dentro); anônimo não tem o que fazer.
revoke execute on function public.request_refund(uuid, text)         from public, anon;
revoke execute on function public.request_product_return(uuid, text) from public, anon;
revoke execute on function public.touch_session(uuid, text)          from public, anon;
revoke execute on function public.curso_tem_aluno(uuid)              from public, anon;

grant execute on function public.request_refund(uuid, text)         to authenticated, service_role;
grant execute on function public.request_product_return(uuid, text) to authenticated, service_role;
grant execute on function public.touch_session(uuid, text)          to authenticated, service_role;
grant execute on function public.curso_tem_aluno(uuid)              to authenticated, service_role;

-- NÃO mexer: get_my_role, get_my_raw_role, tem_matricula_ativa e
-- e_professor_do_curso aparecem em policies, que rodam como o papel que
-- consulta — anon precisa de EXECUTE (lição da 00014).

-- 3. Funções futuras nascem fechadas. Quem criar uma RPC nova precisa conceder
-- EXECUTE explicitamente (falha fechada em vez de aberta).
alter default privileges in schema public revoke execute on functions from public;
