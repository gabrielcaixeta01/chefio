import { NextResponse, type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/middleware'
import { verificarLimiteDeSessoes, limparSessaoLocal } from '@/lib/auth/sessoes'

// `/aluno` não aparece aqui de propósito (decisão 4.3): a área do aluno é de
// qualquer pessoa logada, porque professor e admin também compram curso. Quem
// guarda ali é o layout, com requireAuth().
const ROLE_ROUTES: Record<string, string> = {
  '/admin': 'admin',
  '/professor': 'teacher',
}

const DASHBOARD_BY_ROLE: Record<string, string> = {
  admin: '/admin',
  teacher: '/professor',
  student: '/aluno',
}

/**
 * `NextResponse.redirect()` cria uma resposta nova — os cookies de sessão que
 * `updateSession()` acabou de renovar vivem em `supabaseResponse` e seriam
 * descartados. Sem copiar, um access token expirado nunca é substituído: o
 * browser reenvia o token velho, `getUser()` devolve null de novo e a pessoa
 * fica em loop entre a rota protegida e o /login. Só aparece em produção,
 * porque em dev a sessão raramente expira no meio do teste.
 */
function redirectPreservandoSessao(url: URL, base: NextResponse) {
  const response = NextResponse.redirect(url)
  base.cookies.getAll().forEach((cookie) => response.cookies.set(cookie))
  return response
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Se as credenciais do Supabase não estiverem configuradas, passa direto (dev sem backend)
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    return NextResponse.next()
  }

  let sessao: Awaited<ReturnType<typeof updateSession>>
  try {
    sessao = await updateSession(request)
  } catch (err) {
    // Auth fora do ar ou lento demais. Página pública segue (ela mesma trata
    // a falta de dados); área logada não dá pra liberar sem saber quem é.
    console.error('[middleware] sessão indisponível:', err)
    const privada = pathname.startsWith('/aluno') || Object.keys(ROLE_ROUTES).some((p) => pathname.startsWith(p))
    if (!privada) return NextResponse.next()
    return new NextResponse('Serviço temporariamente indisponível. Tente novamente em instantes.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' },
    })
  }
  const { supabaseResponse, user, supabase } = sessao

  // Duas sessões simultâneas por conta (decisão 3.6). O carimbo só vai ao
  // banco a cada 3 minutos; na rota que assina a URL do vídeo ele vai sempre,
  // porque é ali que a conta emprestada valeria alguma coisa.
  if (user) {
    const derrubada = await verificarLimiteDeSessoes(request, supabaseResponse, supabase, {
      forcar: pathname.startsWith('/api/bunny/signed-url'),
    })

    if (derrubada) {
      // Rota de API respondendo HTML de login quebraria o player em silêncio.
      if (pathname.startsWith('/api/')) {
        const negado = NextResponse.json({ error: 'sessao_encerrada' }, { status: 401 })
        limparSessaoLocal(request, negado)
        return negado
      }

      const loginUrl = request.nextUrl.clone()
      loginUrl.pathname = '/login'
      loginUrl.search = ''
      loginUrl.searchParams.set('erro', 'sessao_encerrada')
      const saida = NextResponse.redirect(loginUrl)
      limparSessaoLocal(request, saida)
      return saida
    }
  }

  // Protege rotas privadas
  const protectedPrefix = Object.keys(ROLE_ROUTES).find((prefix) =>
    pathname.startsWith(prefix)
  )
  const exigeSessao = protectedPrefix !== undefined || pathname.startsWith('/aluno')

  // Role vem do JWT (app_metadata), sincronizado via trigger — sem SELECT em profiles.
  // 'owner' (dono/financeiro, migration 00015) é um admin com poderes a mais:
  // mesmas rotas, mesmo dashboard. A diferença só aparece na edição de comissão.
  const rawRole = user?.app_metadata?.role as string | undefined
  const role = rawRole === 'owner' ? 'admin' : rawRole

  if (exigeSessao) {
    // Não autenticado → redireciona para login
    if (!user) {
      const loginUrl = request.nextUrl.clone()
      loginUrl.pathname = '/login'
      loginUrl.searchParams.set('next', pathname)
      return redirectPreservandoSessao(loginUrl, supabaseResponse)
    }
  }

  if (protectedPrefix) {
    const requiredRole = ROLE_ROUTES[protectedPrefix]

    if (role !== requiredRole) {
      // Role errado → redireciona para o dashboard correto.
      // Autenticado mas sem claim de role (JWT emitido antes da 00005, ou
      // trigger que não rodou) cairia em /login e voltaria pra cá em loop,
      // já que a regra de baixo só desvia de /login quem TEM role. Mandar
      // pra home quebra o ciclo e deixa a pessoa navegar.
      const correctDashboard = role ? DASHBOARD_BY_ROLE[role] ?? '/' : '/'
      const redirectUrl = request.nextUrl.clone()
      redirectUrl.pathname = correctDashboard
      redirectUrl.search = ''
      return redirectPreservandoSessao(redirectUrl, supabaseResponse)
    }
  }

  // Usuário autenticado tentando acessar /login ou /cadastro → redireciona
  if (user && role && (pathname === '/login' || pathname === '/cadastro')) {
    const redirectUrl = request.nextUrl.clone()
    redirectUrl.pathname = DASHBOARD_BY_ROLE[role] ?? '/'
    redirectUrl.search = ''
    return redirectPreservandoSessao(redirectUrl, supabaseResponse)
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
