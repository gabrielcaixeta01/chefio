import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

const fake = criarSupabaseFalso()
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => fake.client,
  createAdminClient: () => fake.client,
}))

const refunds: { payment_intent: string }[] = []
let refundsCreate: () => Promise<unknown> = async () => ({ id: 're_1' })
vi.mock('stripe', () => ({
  default: class {
    refunds = {
      create: async (p: { payment_intent: string }) => {
        refunds.push(p)
        return refundsCreate()
      },
    }
  },
}))

import { POST } from './route'

function req(corpo: unknown, headers: Record<string, string> = {}) {
  return {
    url: 'http://localhost/api/reembolso',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', ...headers }),
    json: async () => {
      if (corpo === 'invalido') throw new SyntaxError('bad json')
      return corpo
    },
  } as unknown as NextRequest
}

const MATRICULA = { id: 'e1', student_id: 's1', course_id: 'c1', amount_paid: 85, stripe_payment_intent_id: 'pi_1' }
const processou = () => fake.estado.rpcs.some((r) => r.nome === 'process_refund')

beforeEach(() => {
  fake.limpar()
  refunds.length = 0
  refundsCreate = async () => ({ id: 're_1' })
  fake.estado.usuario = { id: 's1' }
  fake.estado.resultados['enrollments.select'] = { data: MATRICULA }
  fake.estado.resultados['lessons.select'] = { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] }
  fake.estado.resultados['lesson_progress.select'] = { count: 1 } // 25%
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/reembolso — entrada', () => {
  it('403 para origem de outro site', async () => {
    expect((await POST(req({ enrollmentId: 'e1' }, { origin: 'https://evil.com' }))).status).toBe(403)
    expect(fake.estado.rpcs).toHaveLength(0)
  })

  it('401 sem login', async () => {
    fake.estado.usuario = null
    expect((await POST(req({ enrollmentId: 'e1' }))).status).toBe(401)
  })

  it.each([['sem enrollmentId', {}], ['JSON inválido', 'invalido']])('400: %s', async (_n, corpo) => {
    expect((await POST(req(corpo))).status).toBe(400)
    expect(fake.estado.rpcs).toHaveLength(0)
  })

  it('devolve a mensagem de request_refund (prazo, dono, pedido único) com 400', async () => {
    fake.estado.resultadosRpc.request_refund = { error: { message: 'O prazo de 7 dias já passou.' } }
    const r = await POST(req({ enrollmentId: 'e1' }))
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ erro: 'O prazo de 7 dias já passou.' })
    expect(refunds).toHaveLength(0)
  })

  it('repassa o motivo ao banco (vazio quando ausente)', async () => {
    await POST(req({ enrollmentId: 'e1', motivo: 'não gostei' }))
    expect(fake.estado.rpcs[0]).toEqual({ nome: 'request_refund', args: { p_enrollment_id: 'e1', p_reason: 'não gostei' } })
    fake.estado.rpcs.length = 0
    await POST(req({ enrollmentId: 'e1' }))
    expect(fake.estado.rpcs[0].args).toMatchObject({ p_reason: '' })
  })
})

describe('POST /api/reembolso — decisão automática', () => {
  it('até 30% assistido: devolve no Stripe, baixa a matrícula e responde refunded', async () => {
    const r = await POST(req({ enrollmentId: 'e1' }))
    expect(await r.json()).toEqual({ status: 'refunded' })
    expect(refunds).toEqual([{ payment_intent: 'pi_1' }])
    expect(processou()).toBe(true)
  })

  it('acima de 30%: só fica na fila do admin, sem mexer em dinheiro', async () => {
    fake.estado.resultados['lesson_progress.select'] = { count: 2 } // 50%
    expect(await (await POST(req({ enrollmentId: 'e1' }))).json()).toEqual({ status: 'requested', progresso: 50 })
    expect(refunds).toHaveLength(0)
    expect(processou()).toBe(false)
  })

  it('exatamente 30% ainda é automático', async () => {
    fake.estado.resultados['lessons.select'] = { data: Array.from({ length: 10 }, (_, i) => ({ id: `l${i}` })) }
    fake.estado.resultados['lesson_progress.select'] = { count: 3 }
    expect((await (await POST(req({ enrollmentId: 'e1' }))).json()).status).toBe('refunded')
  })

  it('matrícula não encontrada: pedido fica na fila', async () => {
    fake.estado.resultados['enrollments.select'] = { data: null }
    expect(await (await POST(req({ enrollmentId: 'e1' }))).json()).toEqual({ status: 'requested' })
    expect(refunds).toHaveLength(0)
  })

  it('erro ao ler a matrícula: pedido fica na fila, sem reembolso', async () => {
    fake.estado.resultados['enrollments.select'] = { error: { message: 'down' } }
    expect(await (await POST(req({ enrollmentId: 'e1' }))).json()).toEqual({ status: 'requested' })
    expect(refunds).toHaveLength(0)
  })

  it('erro ao ler o progresso NÃO libera reembolso automático', async () => {
    fake.estado.resultados['lessons.select'] = { error: { message: 'down' } }
    expect(await (await POST(req({ enrollmentId: 'e1' }))).json()).toEqual({ status: 'requested' })
    expect(refunds).toHaveLength(0)
    expect(processou()).toBe(false)
  })

  it('gateway recusando mantém o pedido na fila e informa o erro', async () => {
    refundsCreate = async () => { throw Object.assign(new Error('x'), { code: 'card_declined' }) }
    const corpo = await (await POST(req({ enrollmentId: 'e1' }))).json()
    expect(corpo).toEqual({ status: 'requested', erro: 'O gateway recusou o reembolso.' })
    expect(processou()).toBe(false)
  })
})
