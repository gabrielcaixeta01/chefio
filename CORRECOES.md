# Correções pendentes — revisão de 17/12/2026

Revisão feita só por leitura de código, `tsc`, `npm audit`, build e `next start`
com Supabase falso. **Nada foi verificado no banco de produção.** Legenda:
✅ implementado no código (aguarda aplicar/deploy) · ⏳ pendente · ❓ suspeita.

## Ações suas (não dá para fazer pelo código)

1. **Aplicar as migrations 00027, 00028, 00029 e 00030** (a 00013 é um no-op, aplicar é opcional) no SQL Editor, nessa ordem.
   Depois rodar a query de verificação do cabeçalho da 00027 (anon/authenticated
   devem ser `false` nas 6 funções de service_role).
2. **C2 — rotacionar chaves se necessário.** O histórico do git tem valores com
   prefixo `sk_test_` / `whsec_` em `.env.example`. Confira com
   `git log -p -- .env.example` se são placeholders; se algum for real, rotacione
   no Stripe. `.claude/settings.local.json` saiu do versionamento (ainda existe
   no histórico, mas só com caminhos locais).
3. **CSP:** hoje em `Content-Security-Policy-Report-Only`. Teste login, player,
   upload de vídeo e checkout com o console aberto; sem violações, troque a chave
   em `next.config.mjs` para `Content-Security-Policy`.
4. **Deploy** e conferir `/`, `/cursos`, login e uma aula.

## Crítico

| # | Achado | Status |
|---|--------|--------|
| C1 | RPCs `SECURITY DEFINER` revogadas só de anon/authenticated, não de PUBLIC (`anonymize_account`, `process_refund`, `redeem_coupon`, `create_pending_order`, `confirm_product_order`, `resolve_product_return`) | ✅ `00027_revoke_execute_public.sql` (corrigida: `create_product_order` já não existe desde a 00021) |
| C2 | Possível segredo no histórico do git; `settings.local.json` versionado | ✅ arquivo untracked + `.gitignore` · ❓ rotação depende de você |
| C3 | Next 14.2.35 com vulnerabilidades críticas no `npm audit` | ✅ `npm audit fix` (35 → 27 vulns) · ✅ branch `chore/next-16`: Next 16.5.3, React 19, tiptap 3.35, `middleware.ts` → `proxy.ts`; `npm audit --omit=dev` = 0 vulnerabilidades · ⏳ falta testar logado e fazer o merge |

## Alto

| # | Achado | Status |
|---|--------|--------|
| A1 | Aluno apaga/zera o próprio `lesson_progress` e burla o reembolso automático (`lib/pagamentos/reembolso.ts:13`) | ✅ `00028_lesson_progress_sem_burla.sql` (sem DELETE, `completed_at` de mão única) |
| A2 | Qualquer professor altera/apaga thumbnails de outros (`00008`) | ✅ `00029_thumbnails_por_pasta.sql` |
| A3 | Sem headers de segurança | ✅ `next.config.mjs` (CSP em Report-Only) |
| A4 | Supabase fora do ar: ISR sobrescreve página boa com tela de erro; sem timeout | ✅ home relança erro em runtime (mantém versão antiga); timeout de 8s nos clients (5s no middleware) em `lib/supabase/fetch.ts` · ⏳ `/cursos` ainda levou ~7s com host inexistente (provável DNS/retry) |

## Médio

| # | Achado | Arquivo | Status |
|---|--------|---------|--------|
| M1 | Middleware sem `try/catch`/timeout | `middleware.ts` (`proxy.ts` na branch do Next 16) | ✅ (503 em área logada, pública segue) |
| M2 | `stripe.checkout.sessions.create` sem `try/catch`: cupom 100% ou valor abaixo do mínimo vira 500 cru; pedido `pending` órfão na loja | `app/api/stripe/checkout/route.ts`, `checkout-products/route.ts` | ✅ valor < R$ 0,50 redireciona com erro, falha do Stripe tratada, pedido `pending` apagado · ⏳ `max_redemptions` ainda pode estourar (baixa só no webhook, por decisão de projeto) |
| M3 | Upload de vídeo sem rate limit por professor; erro bruto do Bunny devolvido ao cliente | `app/api/bunny/upload-url/route.ts` | ✅ 20 credenciais/hora por professor (tabela `upload_attempts`, 00030; falha aberta se a tabela não responder), erro do Bunny só no log · ⏳ o tamanho do arquivo ainda é o que o cliente declara (o Bunny corta no limite da library) |
| M4 | URL assinada do vídeo vale 4h e é compartilhável | `app/api/bunny/signed-url/route.ts` | ✅ reduzida para 1h |
| M5 | `lessons_enrolled_student_read` não olha `refunded_at` | migration 00002 | ✅ falso positivo: a 00016 já filtra `refunded_at is null` (aulas e anexos) |
| M6 | Queries sem checar `error` (viram "vazio") | `admin/pedidos`, `admin/professores`, `admin/conta`, `curso/[slug]` (bio), `lib/pagamentos/reembolso.ts`, `PurchaseBox.tsx` | ✅ erro agora lança (cai no `error.tsx` da área) ou é logado; `progressoDoAluno` lança e a rota de reembolso manda o pedido para a fila do admin · ✅ `signed-url`, `upload-url` (`.single()`: só PGRST116 vira 404, o resto 500), `auth/callback` e `conta` (avatar) também tratados |
| M7 | Schema não totalmente versionado: falta 00013, buckets manuais, sem CI de migrations | `supabase/` | ✅ 00013 reservada (sem buraco); buckets e limites de tamanho/MIME versionados na 00030; `scripts/check-migrations.mjs` + `.github/workflows/ci.yml` (migrations, tsc, build) · ⏳ aplicar as migrations num banco efêmero no CI (Supabase CLI + Docker) não foi feito · nota: `handle_new_user` já estava versionado na 00001, o apontamento original estava errado |

## Baixo

- Bucket `avatars`: ✅ limite de 2 MB e só imagem na 00030.
- `lessons_free_preview_read` expõe `bunny_video_id` das prévias e não olha status do curso.
- `lesson_products_public_read` (`using (true)`) e `profiles_teacher_public_read` (linha inteira) são amplas.
- Webhook do Bunny: segredo aceito por querystring (vai para logs); `req.json()` sem proteção (`webhook/route.ts:24`); `update`s ignoram erro.
- Rotas JSON de mutação sem `origemConfiavel` (cookies `SameSite=Lax` cobrem; defesa em profundidade).
- `<img>` cru em 8 lugares em vez de `next/image`; `select('*')` em 7 páginas.
- Bundle: `/aluno/cursos/[slug]` ~302 kB, página da aula ~306 kB.
- Dependências atrasadas (`@supabase/ssr` 0.10 → 0.12, `lucide-react`, ~20 pacotes). Sem testes e sem ESLint.

## Não verificado

Estado real do banco (policies/grants só do dashboard, configs dos buckets),
conteúdo dos segredos no histórico, fluxos logados de ponta a ponta, Bunny.
