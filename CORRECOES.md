# Correções pendentes — revisão de 17/12/2026

Revisão feita só por leitura de código, `tsc`, `npm audit`, build e `next start`
com Supabase falso. **O banco de produção só foi consultado por você (migrations e a query de verificação).** Legenda:
✅ implementado no código (aguarda aplicar/deploy) · ⏳ pendente · ❓ suspeita.

## Ações suas (não dá para fazer pelo código)

1. ✅ **Migrations 00027 a 00031 aplicadas** em 17/12/2026, sem erro (a 00013 é um no-op, aplicar é opcional). Query de verificação da 00027 conferida: as 6 RPCs de pagamento/conta ficaram fechadas para `anon` e `authenticated`.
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
- ✅ `lessons_free_preview_read` só para logado e curso aprovado; `lesson_products_public_read` só para logado (00031, aplicada). Seguem abertos: `profiles_teacher_public_read` expõe a linha inteira (inclui `marketing_opt_in`) — corrigir exige uma view pública de professores e trocar os embeds `teacher:profiles(name)`, e um `revoke` de coluna quebraria o `select('*')` do próprio usuário; e `bunny_video_id` das prévias ainda é legível por usuário logado (a rota de vídeo lê com a sessão dele).
- Webhook do Bunny: ✅ JSON inválido → 400 e erro de banco → 500 (o Bunny reenvia). O segredo continua na querystring, porque o Bunny não envia headers customizados.
- ✅ `origemConfiavel` em todas as rotas de mutação com cookie (devolucao, reembolso, conta, admin/*, bunny/video, bunny/upload-url, aulas/posicao, connect/onboarding).
- ✅ `<img>` com `loading="lazy"` e `decoding="async"`; não migrei para `next/image` porque `image_url` de produto aceita qualquer host. ⏳ `select('*')` em 7 páginas (baixo valor, risco de tipos).
- Bundle: `/aluno/cursos/[slug]` ~302 kB, página da aula ~306 kB.
- ✅ Dependências em dia dentro do range (`@supabase/ssr` 0.12 etc.); ✅ `stripe` 23 e `@hookform/resolvers` 7; ⏳ `typescript` 7 espera o `typescript-eslint` (suporte previsto em ≥7.1, issue 10940; o `eslint-config-next` exige TS <6.1) e `@types/node` 26 não vale: os tipos devem seguir o Node do runtime/CI (22). ✅ ESLint (`npm run lint`, `no-floating-promises` como erro; ⏳ 79 avisos de dívida: `any`, `set-state-in-effect`) e Vitest (`npm test`: frete, utils, CSRF, vídeo e webhook do Stripe), ambos no CI com Node 22. ✅ Rotas de checkout (curso e loja) cobertas: guardas, cupom, split, rollback do pedido pendente. ✅ Reembolso coberto (`lib/pagamentos/reembolso`, `/api/reembolso`, `/api/admin/reembolso`). ✅ Devolução da loja coberta (`/api/devolucao`, `/api/admin/devolucao`). ✅ Stripe Connect coberto (onboarding, return, dashboard). ⏳ Sem testes de componentes. ✅ Erros do Stripe tratados em `connect/onboarding` (502; conta já gravada é reaproveitada no próximo clique) e `connect/return` (`error=stripe_indisponivel`, sem ativar).

## Não verificado

Estado real do banco (policies/grants só do dashboard, configs dos buckets),
conteúdo dos segredos no histórico, fluxos logados de ponta a ponta, Bunny.

- ✅ Receita da plataforma ignorava a loja (`/admin/financeiro`, `/admin`): migration `00032_receita_inclui_loja.sql` soma pedidos `paid/shipped/delivered` sem devolução, sem o frete, nas 3 RPCs de admin (e refaz o guard com `is distinct from`, que a 00016 tinha voltado para `<>`). ✅ **00032 aplicada** em 17/12/2026. ⏳ Conferir `/admin/financeiro` (receita bruta e da plataforma devem subir pelo valor da loja).
