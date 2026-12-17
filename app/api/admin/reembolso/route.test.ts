import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

const fake = criarSupabaseFalso()
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => fake.client }))

type UsuarioFalso = { id: string; app_metadata: { role?: string } } | null
let usuario: UsuarioFalso = null
vi.mock('@/lib/auth/session', () => ({
  getAuthedUser: async () => usuario,
  roleFromUser: (u: UsuarioFalso) => u?.app_metadata?.role ?? null,
}))

const refunds: { payment_intent: string }[] = []
vi.mock('stripe', () => ({
  default: class {
    refunds = { create: async (p: { payment_intent: string }) => { refunds.push(p); return {} } }
  },
}))

import { POST } from './route'

function req(corpo: unknown, headers: Record<string, string> = {}) {
  return {
    url: 'http://localhost/api/admin/reembolso',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', ...headers }),
    json: async () => {
      if (corpo === 'invalido') throw new SyntaxError('bad json')
      return corpo
    },
  } as unknown as NextRequest
}

const PEDIDO = { id: 'e1', amount_paid: 85, stripe_payment_intent_id: 'pi_1', refund_status: 'requested' }
const aprovar = { enrollmentId: 'e1', decisao: 'aprovar', nota: 'ok' }
const recusar = { enrollmentId: 'e1', decisao: 'recusar', nota: 'assistiu muito' }
const atualizacoes = () => fake.estado.escritas.filter((e) => e.tabela === 'enrollments' && e.op === 'update')

beforeEach(() => {
  fake.limpar()
  refunds.length = 0
  usuario = { id: 'adm1', app_metadata: { role: 'admin' } }
  fake.estado.resultados['enrollments.select'] = { data: PEDIDO }
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/admin/reembolso — acesso', () => {
  it('403 para origem de outro site', async () => {
    expect((await POST(req(aprovar, { origin: 'https://evil.com' }))).status).toBe(403)
  })

  it.each([['sem sessão', null], ['aluno', { id: 'x', app_metadata: { role: 'student' } }], ['professor', { id: 'x', app_metadata: { role: 'teacher' } }]])(
    '403 para %s, sem tocar em dinheiro',
    async (_n, u) => {
      usuario = u as UsuarioFalso
      expect((await POST(req(aprovar))).status).toBe(403)
      expect(refunds).toHaveLength(0)
      expect(fake.estado.escritas).toHaveLength(0)
    }
  )

  it('owner também decide', async () => {
    usuario = { id: 'own1', app_metadata: { role: 'owner' } }
    expect((await POST(req(aprovar))).status).toBe(200)
  })

  it.each([
    ['sem matrícula', { decisao: 'aprovar' }],
    ['decisão desconhecida', { enrollmentId: 'e1', decisao: 'talvez' }],
    ['JSON inválido', 'invalido'],
  ])('400: %s', async (_n, corpo) => {
    expect((await POST(req(corpo))).status).toBe(400)
  })
})

describe('POST /api/admin/reembolso — estado do pedido', () => {
  it('500 se não conseguir ler a matrícula', async () => {
    fake.estado.resultados['enrollments.select'] = { error: { message: 'down' } }
    expect((await POST(req(aprovar))).status).toBe(500)
  })

  it('404 se não existir', async () => {
    fake.estado.resultados['enrollments.select'] = { data: null }
    expect((await POST(req(aprovar))).status).toBe(404)
  })

  it.each(['none', 'rejected', 'refunded'])('409 se o pedido já está "%s" (evita pagar duas vezes)', async (status) => {
    fake.estado.resultados['enrollments.select'] = { data: { ...PEDIDO, refund_status: status } }
    expect((await POST(req(aprovar))).status).toBe(409)
    expect(refunds).toHaveLength(0)
  })
})

describe('POST /api/admin/reembolso — decisão', () => {
  it('recusar grava a nota e o autor, sem Stripe nem baixa', async () => {
    const r = await POST(req(recusar))
    expect(await r.json()).toEqual({ status: 'rejected' })
    expect(atualizacoes()[0].args).toEqual({ refund_status: 'rejected', refund_review_note: 'assistiu muito', refunded_by: 'adm1' })
    expect(refunds).toHaveLength(0)
    expect(fake.estado.rpcs).toHaveLength(0)
  })

  it('recusar sem nota grava null', async () => {
    await POST(req({ enrollmentId: 'e1', decisao: 'recusar' }))
    expect(atualizacoes()[0].args).toMatchObject({ refund_review_note: null })
  })

  it('500 quando a recusa não é gravada', async () => {
    fake.estado.resultados['enrollments.update'] = { error: { message: 'down' } }
    expect((await POST(req(recusar))).status).toBe(500)
  })

  it('aprovar devolve no Stripe, baixa com clawback e registra nota e autor', async () => {
    const r = await POST(req(aprovar))
    expect(await r.json()).toEqual({ status: 'refunded' })
    expect(refunds).toEqual([{ payment_intent: 'pi_1' }])
    expect(fake.estado.rpcs[0]).toEqual({
      nome: 'process_refund',
      args: { p_enrollment_id: 'e1', p_amount: 85, p_clawback: true, p_status: 'refunded' },
    })
    expect(atualizacoes()[0].args).toEqual({ refund_review_note: 'ok', refunded_by: 'adm1' })
  })

  it('502 quando o reembolso falha, sem registrar nota como se tivesse dado certo', async () => {
    fake.estado.resultadosRpc.process_refund = { error: { message: 'boom' } }
    expect((await POST(req(aprovar))).status).toBe(502)
    expect(atualizacoes()).toHaveLength(0)
  })

  it('falha ao gravar nota/autor não derruba um reembolso já feito', async () => {
    fake.estado.resultados['enrollments.update'] = { error: { message: 'down' } }
    const r = await POST(req(aprovar))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ status: 'refunded' })
  })
})
