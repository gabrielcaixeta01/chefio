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

const contasConsultadas: string[] = []
let criarLink: (conta: string) => Promise<{ url: string }> = async () => ({ url: 'https://connect.stripe.test/login/abc' })
vi.mock('stripe', () => ({
  default: class {
    accounts = {
      createLoginLink: async (conta: string) => {
        contasConsultadas.push(conta)
        return criarLink(conta)
      },
    }
  },
}))

import { GET } from './route'

const req = () => ({ url: 'http://localhost/api/stripe/connect/dashboard' }) as unknown as NextRequest
const destino = (r: Response) => r.headers.get('location')

beforeEach(() => {
  fake.limpar()
  contasConsultadas.length = 0
  criarLink = async () => ({ url: 'https://connect.stripe.test/login/abc' })
  usuario = { id: 't1', app_metadata: { role: 'teacher' } }
  fake.estado.resultados['teacher_profiles.select'] = { data: { stripe_account_id: 'acct_1' } }
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/stripe/connect/dashboard', () => {
  it('sem STRIPE_SECRET_KEY volta ao faturamento com erro', async () => {
    delete process.env.STRIPE_SECRET_KEY
    expect(destino(await GET(req()))).toBe('http://localhost/professor/faturamento?erro=stripe_nao_configurado')
  })

  it('sem sessão vai para o login', async () => {
    usuario = null
    expect(destino(await GET(req()))).toBe('http://localhost/login')
    expect(contasConsultadas).toHaveLength(0)
  })

  it.each(['student', 'admin', 'owner'])('role %s é mandada para a home, sem link', async (role) => {
    usuario = { id: 'x', app_metadata: { role } }
    expect(destino(await GET(req()))).toBe('http://localhost/')
    expect(contasConsultadas).toHaveLength(0)
  })

  it('falha ao ler o perfil não é confundida com "sem conta"', async () => {
    fake.estado.resultados['teacher_profiles.select'] = { error: { message: 'down' } }
    expect(destino(await GET(req()))).toContain('erro=falha_temporaria')
    expect(contasConsultadas).toHaveLength(0)
  })

  it.each([
    ['sem linha de perfil', { data: null }],
    ['perfil sem conta Stripe', { data: { stripe_account_id: null } }],
  ])('%s: avisa que a conta não está conectada', async (_n, resultado) => {
    fake.estado.resultados['teacher_profiles.select'] = resultado
    expect(destino(await GET(req()))).toContain('erro=conta_nao_conectada')
    expect(contasConsultadas).toHaveLength(0)
  })

  it('gera o login link da conta do próprio professor e redireciona para ele', async () => {
    const r = await GET(req())
    expect(destino(r)).toBe('https://connect.stripe.test/login/abc')
    expect(contasConsultadas).toEqual(['acct_1'])
  })

  it('Stripe recusando (onboarding incompleto) volta com erro, não 500', async () => {
    criarLink = async () => { throw new Error('onboarding incompleto') }
    expect(destino(await GET(req()))).toContain('erro=onboarding_incompleto')
  })
})
