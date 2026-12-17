import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

type Result = { data?: unknown; error?: { code?: string; message?: string } | null }

// --- Stripe: só `webhooks.constructEvent` importa; o evento vem do teste. ---
let proximoEvento: unknown = null
let assinaturaInvalida = false
vi.mock('stripe', () => ({
  default: class {
    webhooks = {
      constructEvent: () => {
        if (assinaturaInvalida) throw new Error('bad sig')
        return proximoEvento
      },
    }
  },
}))

// --- Supabase: builder encadeável que registra as chamadas e devolve o que o teste configurou. ---
const chamadas: { tabela: string; op: string; args: unknown }[] = []
const rpcs: { nome: string; args: unknown }[] = []
let resultados: Record<string, Result> = {} // chave: "tabela.op"
let resultadosRpc: Record<string, Result> = {}

function builder(tabela: string) {
  let op = 'select'
  const resolver = () => {
    const r = resultados[`${tabela}.${op}`] ?? {}
    return Promise.resolve({ data: r.data ?? null, error: r.error ?? null })
  }
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'not', 'is']) b[m] = () => b
  for (const m of ['insert', 'update']) {
    b[m] = (args: unknown) => {
      op = m
      chamadas.push({ tabela, op: m, args })
      return b
    }
  }
  b.maybeSingle = resolver
  b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => resolver().then(ok, ko)
  return b
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: builder,
    rpc: (nome: string, args: unknown) => {
      rpcs.push({ nome, args })
      const r = resultadosRpc[nome] ?? {}
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null })
    },
  }),
}))

import { POST } from './route'

const req = () =>
  ({ text: async () => '{}', headers: new Headers({ 'stripe-signature': 't=1,v1=x' }) }) as unknown as NextRequest

const checkout = (metadata: Record<string, string>, extra: object = {}) => ({
  type: 'checkout.session.completed',
  data: { object: { id: 'cs_1', amount_total: 8500, payment_intent: 'pi_1', metadata, ...extra } },
})

beforeEach(() => {
  chamadas.length = 0
  rpcs.length = 0
  resultados = {}
  resultadosRpc = {}
  assinaturaInvalida = false
  proximoEvento = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test'
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'srk'
})

describe('webhook Stripe — entrada', () => {
  it('503 sem chaves do Stripe', async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET
    expect((await POST(req())).status).toBe(503)
  })

  it('400 com assinatura inválida', async () => {
    assinaturaInvalida = true
    expect((await POST(req())).status).toBe(400)
  })

  it('200 para evento que não tratamos (evita retry por dias)', async () => {
    proximoEvento = { type: 'customer.created', data: { object: {} } }
    expect((await POST(req())).status).toBe(200)
    expect(chamadas).toHaveLength(0)
  })
})

describe('webhook Stripe — matrícula em curso', () => {
  const meta = { courseId: 'c1', studentId: 's1', teacherId: 't1' }

  it('200 sem gravar nada quando faltam courseId/studentId', async () => {
    proximoEvento = checkout({ teacherId: 't1' })
    expect((await POST(req())).status).toBe(200)
    expect(chamadas).toHaveLength(0)
  })

  it('cria matrícula e payout com a comissão padrão (15%)', async () => {
    proximoEvento = checkout(meta)
    expect((await POST(req())).status).toBe(200)
    expect(chamadas.find((c) => c.tabela === 'enrollments')?.args).toMatchObject({
      student_id: 's1', course_id: 'c1', amount_paid: 85, stripe_payment_intent_id: 'pi_1',
    })
    const payout = chamadas.find((c) => c.tabela === 'teacher_payouts')?.args as { amount: number; stripe_transfer_id: string }
    expect(payout.amount).toBeCloseTo(72.25) // 85 * 0.85
    expect(payout.stripe_transfer_id).toBe('cs_1')
  })

  it('usa a comissão do professor quando existe', async () => {
    resultados['teacher_profiles.select'] = { data: { commission_rate: 20 } }
    proximoEvento = checkout(meta)
    await POST(req())
    const payout = chamadas.find((c) => c.tabela === 'teacher_payouts')?.args as { amount: number }
    expect(payout.amount).toBeCloseTo(68) // 85 * 0.80
  })

  it('com cupom, o repasse sai do preço cheio (plataforma banca o desconto)', async () => {
    proximoEvento = checkout({ ...meta, couponId: 'cp1', discountAmount: '15' })
    await POST(req())
    const payout = chamadas.find((c) => c.tabela === 'teacher_payouts')?.args as { amount: number }
    expect(payout.amount).toBeCloseTo(85) // (85 + 15) * 0.85
    expect(rpcs.find((r) => r.nome === 'redeem_coupon')?.args).toEqual({ p_coupon_id: 'cp1' })
  })

  it('erro de gravação vira 500 para o Stripe retentar', async () => {
    resultados['enrollments.insert'] = { error: { code: '42501' } }
    proximoEvento = checkout(meta)
    expect((await POST(req())).status).toBe(500)
    expect(chamadas.some((c) => c.tabela === 'teacher_payouts')).toBe(false)
  })

  it('evento repetido (23505, nada reembolsado): 200 sem novo payout', async () => {
    resultados['enrollments.insert'] = { error: { code: '23505' } }
    resultados['enrollments.update'] = { data: null }
    proximoEvento = checkout(meta)
    expect((await POST(req())).status).toBe(200)
    expect(chamadas.some((c) => c.tabela === 'teacher_payouts')).toBe(false)
  })

  it('recompra após reembolso (23505 + matrícula reativada): segue para o payout', async () => {
    resultados['enrollments.insert'] = { error: { code: '23505' } }
    resultados['enrollments.update'] = { data: { id: 'e1' } }
    proximoEvento = checkout(meta)
    expect((await POST(req())).status).toBe(200)
    expect(chamadas.some((c) => c.tabela === 'teacher_payouts')).toBe(true)
  })

  it('falha ao reativar matrícula vira 500', async () => {
    resultados['enrollments.insert'] = { error: { code: '23505' } }
    resultados['enrollments.update'] = { error: { message: 'down' } }
    proximoEvento = checkout(meta)
    expect((await POST(req())).status).toBe(500)
  })

  it('payout duplicado (23505) não derruba o webhook', async () => {
    resultados['teacher_payouts.insert'] = { error: { code: '23505' } }
    proximoEvento = checkout(meta)
    expect((await POST(req())).status).toBe(200)
  })
})

describe('webhook Stripe — chargeback', () => {
  const disputa = (pi: unknown) => ({ type: 'charge.dispute.created', data: { object: { payment_intent: pi } } })

  it('200 quando a disputa não traz payment_intent', async () => {
    proximoEvento = disputa(null)
    expect((await POST(req())).status).toBe(200)
    expect(rpcs).toHaveLength(0)
  })

  it('500 se a busca da matrícula falhar (não pode deixar o acesso)', async () => {
    resultados['enrollments.select'] = { error: { message: 'down' } }
    proximoEvento = disputa('pi_1')
    expect((await POST(req())).status).toBe(500)
    expect(rpcs).toHaveLength(0)
  })

  it('200 só com log quando não há matrícula (pode ser pedido da loja)', async () => {
    proximoEvento = disputa('pi_1')
    expect((await POST(req())).status).toBe(200)
    expect(rpcs).toHaveLength(0)
  })

  it('estorna como chargeback, sem clawback contra o professor', async () => {
    resultados['enrollments.select'] = { data: { id: 'e1', amount_paid: 85 } }
    proximoEvento = disputa({ id: 'pi_1' })
    expect((await POST(req())).status).toBe(200)
    expect(rpcs[0]).toEqual({
      nome: 'process_refund',
      args: { p_enrollment_id: 'e1', p_amount: 85, p_clawback: false, p_status: 'chargeback' },
    })
  })

  it('500 se process_refund falhar', async () => {
    resultados['enrollments.select'] = { data: { id: 'e1', amount_paid: 85 } }
    resultadosRpc.process_refund = { error: { message: 'boom' } }
    proximoEvento = disputa('pi_1')
    expect((await POST(req())).status).toBe(500)
  })
})

describe('webhook Stripe — pedido da loja', () => {
  it('200 sem orderId, sem chamar o banco', async () => {
    proximoEvento = checkout({ type: 'products' })
    expect((await POST(req())).status).toBe(200)
    expect(rpcs).toHaveLength(0)
  })

  it('confirma o pedido lendo o endereço de collected_information', async () => {
    proximoEvento = checkout(
      { type: 'products', orderId: 'o1' },
      { collected_information: { shipping_details: { name: 'Ana', address: { line1: 'Rua A', city: 'SP', postal_code: '01310100', country: 'BR' } } } }
    )
    expect((await POST(req())).status).toBe(200)
    expect(rpcs[0].nome).toBe('confirm_product_order')
    expect(rpcs[0].args).toMatchObject({
      p_order_id: 'o1',
      p_payment_intent_id: 'pi_1',
      p_shipping: { name: 'Ana', line1: 'Rua A', city: 'SP', postal_code: '01310100', line2: null },
    })
  })

  it('cai no shipping_details antigo quando o novo não existe', async () => {
    proximoEvento = checkout(
      { type: 'products', orderId: 'o1' },
      { shipping_details: { name: 'Bia', address: { line1: 'Rua B' } } }
    )
    await POST(req())
    expect(rpcs[0].args).toMatchObject({ p_shipping: { name: 'Bia', line1: 'Rua B' } })
  })

  it('500 se confirm_product_order falhar', async () => {
    resultadosRpc.confirm_product_order = { error: { message: 'x' } }
    proximoEvento = checkout({ type: 'products', orderId: 'o1' })
    expect((await POST(req())).status).toBe(500)
  })
})
