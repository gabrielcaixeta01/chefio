-- ============================================================
-- 00032 — receita da plataforma passa a incluir a loja
--
-- Problema: get_admin_financial_totals, get_admin_monthly_revenue e
-- get_admin_dashboard_stats somavam só `enrollments`. Com a loja ativa, os
-- pedidos pagos ficavam fora da receita bruta — mas os repasses de produto
-- (teacher_payouts.type = 'product_sale') já entravam em total_payouts. Resultado:
-- receita da plataforma = bruto(só cursos) - repasses(cursos + loja), um número
-- menor que o real, podendo até ficar negativo.
--
-- Regra de "pedido que conta como receita":
--   • status in ('paid', 'shipped', 'delivered')  — 'pending' é carrinho aberto;
--   • refunded_at is null                          — devolução aprovada sai (decisão 8.6);
--   • valor = total - shipping_cost                — o frete é repassado à
--     transportadora, não é receita. Se a plataforma passar a ficar com margem
--     de frete, mudar aqui.
--
-- Mantém as assinaturas e os grants da 00012 (anon fora). O guard usa
-- `is distinct from`: `<>` com NULL (sem sessão) avalia NULL e deixaria passar
-- — a 00016 recriou estas funções com `<>` e reabriu o padrão que a 00012
-- tinha fechado; aqui volta a falhar fechado.
-- ============================================================

-- Receita de um pedido, num lugar só para as três funções concordarem.
create or replace view public.v_receita_pedidos as
select
  o.id,
  o.created_at,
  (o.total - coalesce(o.shipping_cost, 0)) as valor
from public.orders o
where o.status in ('paid', 'shipped', 'delivered')
  and o.refunded_at is null;

-- Só as funções security definer abaixo leem a view; nenhum papel de cliente precisa.
revoke all on public.v_receita_pedidos from public, anon, authenticated;

create or replace function public.get_admin_financial_totals()
returns table (total_gross numeric, total_payouts numeric, total_sales bigint)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if (select public.get_my_role()) is distinct from 'admin' then
    raise exception 'Forbidden';
  end if;

  return query
  select
    coalesce((select sum(amount_paid) from public.enrollments where refunded_at is null), 0)
      + coalesce((select sum(valor) from public.v_receita_pedidos), 0),
    coalesce((select sum(amount) from public.teacher_payouts), 0),
    (select count(*) from public.enrollments where refunded_at is null)
      + (select count(*) from public.v_receita_pedidos);
end;
$$;

create or replace function public.get_admin_monthly_revenue(months_back int default 6)
returns table (month text, total numeric)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if (select public.get_my_role()) is distinct from 'admin' then
    raise exception 'Forbidden';
  end if;

  return query
  select to_char(date_trunc('month', v.created_at), 'YYYY-MM') as month,
         sum(v.valor) as total
  from (
    select e.created_at, e.amount_paid as valor
    from public.enrollments e
    where e.refunded_at is null
    union all
    select r.created_at, r.valor
    from public.v_receita_pedidos r
  ) v
  where v.created_at >= date_trunc('month', now()) - ((months_back - 1) || ' months')::interval
  group by 1
  order by 1;
end;
$$;

create or replace function public.get_admin_dashboard_stats()
returns table (
  total_courses bigint,
  pending_courses bigint,
  total_teachers bigint,
  total_students bigint,
  total_revenue numeric
)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if (select public.get_my_role()) is distinct from 'admin' then
    raise exception 'Forbidden';
  end if;

  return query
  select
    (select count(*) from public.courses where status = 'approved'),
    (select count(*) from public.courses where status = 'pending_review'),
    (select count(*) from public.profiles where role = 'teacher'),
    (select count(*) from public.profiles where role = 'student'),
    coalesce((select sum(amount_paid) from public.enrollments where refunded_at is null), 0)
      + coalesce((select sum(valor) from public.v_receita_pedidos), 0);
end;
$$;

-- `create or replace` preserva os grants, mas reafirmar torna a migration
-- autossuficiente (e o check-migrations exige `public` em todo revoke).
revoke execute on function public.get_admin_dashboard_stats()    from public, anon;
revoke execute on function public.get_admin_financial_totals()   from public, anon;
revoke execute on function public.get_admin_monthly_revenue(int) from public, anon;

grant execute on function public.get_admin_dashboard_stats()    to authenticated, service_role;
grant execute on function public.get_admin_financial_totals()   to authenticated, service_role;
grant execute on function public.get_admin_monthly_revenue(int) to authenticated, service_role;
