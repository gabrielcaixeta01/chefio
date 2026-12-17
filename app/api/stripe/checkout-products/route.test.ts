import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

const fake = criarSupabaseFalso()
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => fake.client,
  createAdminClient: () => fake.client,
}))

let paramsDaSessao: Record<string, any> | null = null
let sessaoStripe: () => Promise<{ url: string | null }> = async () => ({ url: 'https://checkout.stripe.test/p1' })
vi.mock('stripe', () => ({
  default: class {
    checkout = {
      sessions: {
        create: async (params: Record<string, any>) => {
          paramsDaSessao = params
          return sessaoStripe()
        },
      },
    }
  },
}))

import { POST } from './route'

function req(corpo: unknown, headers: Record<string, string> = {}) {
  return {
    url: 'http://localhost/api/stripe/checkout-products',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', ...headers }),
    json: async () => {
      if (corpo === 'invalido') throw new SyntaxError('bad json')
      return corpo
    },
  } as unknown as NextRequest
}

const BODY = { items: [{ id: 'p1', quantity: 2 }], cep: '01310-100' }
const ITENS = [{ quantity: 2, unit_price: 25.5, product: { name: 'Faca' } }]

beforeEach(() => {
  fake.limpar()
  paramsDaSessao = null
  sessaoStripe = async () => ({ url: 'https://checkout.stripe.test/p1' })
  fake.estado.usuario = { id: 's1' }
  fake.estado.resultadosRpc.create_pending_order = { data: [{ order_id: 'o1' }] }
  fake.estado.resultados['order_items.select'] = { data: ITENS }
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  process.env.NEXT_PUBLIC_APP_URL = 'https://chefio.test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

const pedidoApagado = () =>
  fake.estado.escritas.some((e) => e.tabela === 'orders' && e.op === 'delete')

describe('checkout da loja — entrada', () => {
  it('403 para origem de outro site', async () => {
    expect((await POST(req(BODY, { origin: 'https://evil.com' }))).status).toBe(403)
  })

  it('401 sem login', async () => {
    fake.estado.usuario = null
    expect((await POST(req(BODY))).status).toBe(401)
  })

  it('503 sem STRIPE_SECRET_KEY', async () => {
    delete process.env.STRIPE_SECRET_KEY
    expect((await POST(req(BODY))).status).toBe(503)
  })

  it('400 com JSON inválido', async () => {
    expect((await POST(req('invalido'))).status).toBe(400)
  })

  it.each([
    ['carrinho vazio', { items: [], cep: '01310100' }],
    ['items não é lista', { items: 'x', cep: '01310100' }],
    ['sem CEP', { items: [{ id: 'p1', quantity: 1 }] }],
    ['CEP incompleto', { items: [{ id: 'p1', quantity: 1 }], cep: '0131' }],
    ['quantidade zero', { items: [{ id: 'p1', quantity: 0 }], cep: '01310100' }],
    ['quantidade negativa', { items: [{ id: 'p1', quantity: -2 }], cep: '01310100' }],
    ['quantidade não numérica', { items: [{ id: 'p1', quantity: 'abc' }], cep: '01310100' }],
    ['item sem id', { items: [{ quantity: 1 }], cep: '01310100' }],
  ])('400: %s', async (_nome, corpo) => {
    expect((await POST(req(corpo))).status).toBe(400)
    expect(fake.estado.rpcs).toHaveLength(0)
  })
})

describe('checkout da loja — pedido', () => {
  it('manda ao banco só id e quantidade; o frete vem do servidor, não do cliente', async () => {
    const body = { items: [{ id: 'p1', quantity: 2, lessonId: 'l9', price: 0.01 }], cep: '01310-100', frete: 0 }
    await POST(req(body))
    expect(fake.estado.rpcs[0]).toEqual({
      nome: 'create_pending_order',
      args: {
        p_student_id: 's1',
        p_items: [{ product_id: 'p1', quantity: 2, lesson_id: 'l9' }],
        p_postal_code: '01310100',
        p_shipping_cost: 23.4, // 18.90 + 1 item extra × 4.50
        p_shipping_days: 3,
      },
    })
  })

  it('o mesmo produto em duas linhas vira dois itens (origem decide a comissão)', async () => {
    await POST(req({ items: [{ id: 'p1', quantity: 1 }, { id: 'p1', quantity: 1, lessonId: 'l1' }], cep: '01310100' }))
    expect((fake.estado.rpcs[0].args as { p_items: unknown[] }).p_items).toEqual([
      { product_id: 'p1', quantity: 1, lesson_id: null },
      { product_id: 'p1', quantity: 1, lesson_id: 'l1' },
    ])
  })

  it('quantidade fracionada é arredondada para baixo', async () => {
    await POST(req({ items: [{ id: 'p1', quantity: 2.9 }], cep: '01310100' }))
    expect((fake.estado.rpcs[0].args as { p_items: { quantity: number }[] }).p_items[0].quantity).toBe(2)
  })

  it('400 com a mensagem do banco quando falta estoque', async () => {
    fake.estado.resultadosRpc.create_pending_order = { error: { message: 'Estoque insuficiente para Faca' } }
    const r = await POST(req(BODY))
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ error: 'Estoque insuficiente para Faca' })
    expect(paramsDaSessao).toBeNull()
  })

  it('400 quando a função não devolve pedido', async () => {
    fake.estado.resultadosRpc.create_pending_order = { data: [] }
    expect((await POST(req(BODY))).status).toBe(400)
  })

  it('500 se os itens não puderem ser lidos', async () => {
    fake.estado.resultados['order_items.select'] = { error: { message: 'down' } }
    expect((await POST(req(BODY))).status).toBe(500)
    expect(paramsDaSessao).toBeNull()
  })

  it('400 se o pedido voltar sem itens', async () => {
    fake.estado.resultados['order_items.select'] = { data: [] }
    expect((await POST(req(BODY))).status).toBe(400)
    expect(paramsDaSessao).toBeNull()
  })
})

describe('checkout da loja — sessão Stripe', () => {
  it('monta a sessão com preço do banco, frete fixo e só pedido na metadata', async () => {
    const r = await POST(req(BODY))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ url: 'https://checkout.stripe.test/p1' })
    expect(paramsDaSessao).toMatchObject({
      mode: 'payment',
      allowed_payment_method_types: ['card'],
      line_items: [{ price_data: { currency: 'brl', unit_amount: 2550, product_data: { name: 'Faca' } }, quantity: 2 }],
      shipping_address_collection: { allowed_countries: ['BR'] },
      metadata: { type: 'products', orderId: 'o1' },
      success_url: 'https://chefio.test/aluno/pedidos?success=true',
      cancel_url: 'https://chefio.test/aluno/loja',
    })
    const frete = paramsDaSessao?.shipping_options[0].shipping_rate_data
    expect(frete.fixed_amount).toEqual({ amount: 2340, currency: 'brl' })
    expect(frete.delivery_estimate.maximum.value).toBe(3)
    expect(frete.delivery_estimate.minimum.value).toBe(1) // nunca abaixo de 1 dia útil
  })

  it('produto sem nome ganha rótulo genérico', async () => {
    fake.estado.resultados['order_items.select'] = { data: [{ quantity: 1, unit_price: 10, product: null }] }
    await POST(req(BODY))
    expect(paramsDaSessao?.line_items[0].price_data.product_data.name).toBe('Produto')
  })

  it('Stripe recusando: 502 e o pedido pendente é apagado', async () => {
    sessaoStripe = async () => { throw new Error('stripe down') }
    expect((await POST(req(BODY))).status).toBe(502)
    expect(pedidoApagado()).toBe(true)
  })

  it('sessão sem url: 502 e o pedido pendente é apagado', async () => {
    sessaoStripe = async () => ({ url: null })
    expect((await POST(req(BODY))).status).toBe(502)
    expect(pedidoApagado()).toBe(true)
  })

  it('no caminho feliz o pedido não é apagado', async () => {
    await POST(req(BODY))
    expect(pedidoApagado()).toBe(false)
  })
})
