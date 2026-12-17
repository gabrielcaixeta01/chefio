import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

const fake = criarSupabaseFalso()
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fake.client }))

type UsuarioFalso = { id: string; app_metadata: { role?: string } } | null
let usuario: UsuarioFalso = null
vi.mock('@/lib/auth/session', () => ({
  getAuthedUser: async () => usuario,
  roleFromUser: (u: UsuarioFalso) => u?.app_metadata?.role ?? null,
}))

const contasCriadas: Record<string, unknown>[] = []
const linksCriados: Record<string, unknown>[] = []
vi.mock('stripe', () => ({
  default: class {
    accounts = {
      create: async (params: Record<string, unknown>) => {
        contasCriadas.push(params)
        return { id: 'acct_novo' }
      },
    }
    accountLinks = {
      create: async (params: Record<string, unknown>) => {
        linksCriados.push(params)
        return { url: 'https://connect.stripe.test/setup/xyz' }
      },
    }
  },
}))

import { POST } from './route'

const req = (headers: Record<string, string> = {}) =>
  ({
    url: 'http://localhost/api/stripe/connect/onboarding',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', ...headers }),
  }) as unknown as NextRequest

beforeEach(() => {
  fake.limpar()
  contasCriadas.length = 0
  linksCriados.length = 0
  usuario = { id: 't1', app_metadata: { role: 'teacher' } }
  fake.estado.resultados['teacher_profiles.select'] = { data: { stripe_account_id: null } }
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  process.env.NEXT_PUBLIC_APP_URL = 'https://chefio.test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/stripe/connect/onboarding — acesso', () => {
  it('403 para origem de outro site', async () => {
    expect((await POST(req({ origin: 'https://evil.com' }))).status).toBe(403)
    expect(contasCriadas).toHaveLength(0)
  })

  it('503 sem STRIPE_SECRET_KEY', async () => {
    delete process.env.STRIPE_SECRET_KEY
    expect((await POST(req())).status).toBe(503)
  })

  it('401 sem sessão', async () => {
    usuario = null
    expect((await POST(req())).status).toBe(401)
    expect(contasCriadas).toHaveLength(0)
  })

  it.each(['student', 'admin', 'owner'])('403 para role %s: só professor abre conta', async (role) => {
    usuario = { id: 'x', app_metadata: { role } }
    expect((await POST(req())).status).toBe(403)
    expect(contasCriadas).toHaveLength(0)
  })
})

describe('POST /api/stripe/connect/onboarding — conta', () => {
  it('professor sem conta: cria Express BR com transfers, grava o id e devolve o link', async () => {
    const r = await POST(req())
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ url: 'https://connect.stripe.test/setup/xyz' })
    expect(contasCriadas).toEqual([{ type: 'express', country: 'BR', capabilities: { transfers: { requested: true } } }])
    expect(fake.estado.escritas.find((e) => e.tabela === 'teacher_profiles')).toMatchObject({
      op: 'update',
      args: { stripe_account_id: 'acct_novo' },
    })
  })

  it('link aponta para páginas do app (refresh) e para a rota de retorno', async () => {
    await POST(req())
    expect(linksCriados[0]).toEqual({
      account: 'acct_novo',
      refresh_url: 'https://chefio.test/professor/onboarding',
      return_url: 'https://chefio.test/api/stripe/connect/return',
      type: 'account_onboarding',
    })
  })

  it('professor que já tem conta reaproveita: não cria outra nem regrava', async () => {
    fake.estado.resultados['teacher_profiles.select'] = { data: { stripe_account_id: 'acct_1' } }
    const r = await POST(req())
    expect(r.status).toBe(200)
    expect(contasCriadas).toHaveLength(0)
    expect(fake.estado.escritas).toHaveLength(0)
    expect(linksCriados[0]).toMatchObject({ account: 'acct_1' })
  })

  it('falha ao ler o perfil dá 500 e NÃO cria conta duplicada', async () => {
    fake.estado.resultados['teacher_profiles.select'] = { error: { message: 'down' } }
    expect((await POST(req())).status).toBe(500)
    expect(contasCriadas).toHaveLength(0)
  })

  it('conta criada mas não gravada: 500 sem gerar link, com o id no log', async () => {
    fake.estado.resultados['teacher_profiles.update'] = { error: { message: 'down' } }
    expect((await POST(req())).status).toBe(500)
    expect(linksCriados).toHaveLength(0)
    expect(console.error).toHaveBeenCalledWith(expect.any(String), 'acct_novo', expect.anything())
  })
})
