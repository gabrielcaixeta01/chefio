import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

const fake = criarSupabaseFalso()
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => fake.client,
  createAdminClient: () => fake.client,
}))

const contasLidas: string[] = []
let conta: { charges_enabled: boolean } = { charges_enabled: true }
let falhaStripe = false
vi.mock('stripe', () => ({
  default: class {
    accounts = {
      retrieve: async (id: string) => {
        contasLidas.push(id)
        if (falhaStripe) throw new Error('stripe down')
        return conta
      },
    }
  },
}))

import { GET } from './route'

const req = () => ({ url: 'http://localhost/api/stripe/connect/return' }) as unknown as NextRequest
const destino = (r: Response) => r.headers.get('location')
const ativacoes = () => fake.estado.escritas.filter((e) => e.tabela === 'teacher_profiles' && e.op === 'update')

beforeEach(() => {
  fake.limpar()
  contasLidas.length = 0
  conta = { charges_enabled: true }
  falhaStripe = false
  fake.estado.usuario = { id: 't1' }
  fake.estado.resultados['teacher_profiles.select'] = { data: { stripe_account_id: 'acct_1' } }
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/stripe/connect/return', () => {
  it('sem STRIPE_SECRET_KEY volta ao onboarding com erro', async () => {
    delete process.env.STRIPE_SECRET_KEY
    expect(destino(await GET(req()))).toBe('http://localhost/professor/onboarding?error=stripe_not_configured')
  })

  it('sem sessão vai para o login', async () => {
    fake.estado.usuario = null
    expect(destino(await GET(req()))).toBe('http://localhost/login')
    expect(ativacoes()).toHaveLength(0)
  })

  it('falha ao ler o perfil não diz que deu tudo certo', async () => {
    fake.estado.resultados['teacher_profiles.select'] = { error: { message: 'down' } }
    expect(destino(await GET(req()))).toContain('error=perfil_nao_lido')
    expect(ativacoes()).toHaveLength(0)
  })

  it('Stripe confirmou charges_enabled: ativa o professor e mostra sucesso', async () => {
    const r = await GET(req())
    expect(destino(r)).toBe('http://localhost/professor/onboarding?success=true')
    expect(contasLidas).toEqual(['acct_1'])
    expect(ativacoes()).toHaveLength(1)
    expect(ativacoes()[0].args).toEqual({ status: 'active' })
  })

  it('onboarding incompleto (charges_enabled false): não ativa', async () => {
    conta = { charges_enabled: false }
    expect(destino(await GET(req()))).toContain('success=true')
    expect(ativacoes()).toHaveLength(0)
  })

  it.each([
    ['sem linha de perfil', { data: null }],
    ['sem conta Stripe', { data: { stripe_account_id: null } }],
  ])('%s: não consulta o Stripe nem ativa', async (_n, resultado) => {
    fake.estado.resultados['teacher_profiles.select'] = resultado
    await GET(req())
    expect(contasLidas).toHaveLength(0)
    expect(ativacoes()).toHaveLength(0)
  })

  it('ativação não gravada vira erro explícito, não sucesso', async () => {
    fake.estado.resultados['teacher_profiles.update'] = { error: { message: 'down' } }
    expect(destino(await GET(req()))).toContain('error=ativacao_falhou')
  })

  it('Stripe fora do ar: avisa, não ativa e não mostra sucesso', async () => {
    falhaStripe = true
    const r = await GET(req())
    expect(r.status).toBeLessThan(400) // é redirect, não 500
    expect(destino(r)).toBe('http://localhost/professor/onboarding?error=stripe_indisponivel')
    expect(ativacoes()).toHaveLength(0)
  })
})
