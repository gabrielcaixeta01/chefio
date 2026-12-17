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
    url: 'http://localhost/api/admin/devolucao',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', ...headers }),
    json: async () => {
      if (corpo === 'invalido') throw new SyntaxError('bad json')
      return corpo
    },
  } as unknown as NextRequest
}

const PEDIDO = { id: 'o1', total: 123.4, stripe_payment_intent_id: 'pi_1', return_status: 'requested' }
const aprovar = { orderId: 'o1', decisao: 'aprovar', nota: 'produto voltou' }
const recusar = { orderId: 'o1', decisao: 'recusar', nota: 'fora do prazo' }
const rpc = (nome: string) => fake.estado.rpcs.find((r) => r.nome === nome)
const autorGravado = () => fake.estado.escritas.find((e) => e.tabela === 'orders' && e.op === 'update')

beforeEach(() => {
  fake.limpar()
  refunds.length = 0
  refundsCreate = async () => ({ id: 're_1' })
  usuario = { id: 'adm1', app_metadata: { role: 'admin' } }
  fake.estado.resultados['orders.select'] = { data: PEDIDO }
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/admin/devolucao — acesso', () => {
  it('403 para origem de outro site', async () => {
    expect((await POST(req(aprovar, { origin: 'https://evil.com' }))).status).toBe(403)
  })

  it.each([
    ['sem sessão', null],
    ['aluno', { id: 'x', app_metadata: { role: 'student' } }],
    ['professor', { id: 'x', app_metadata: { role: 'teacher' } }],
  ])('403 para %s, sem tocar em dinheiro', async (_n, u) => {
    usuario = u as UsuarioFalso
    expect((await POST(req(aprovar))).status).toBe(403)
    expect(refunds).toHaveLength(0)
    expect(fake.estado.rpcs).toHaveLength(0)
  })

  it('owner também decide', async () => {
    usuario = { id: 'own1', app_metadata: { role: 'owner' } }
    expect((await POST(req(aprovar))).status).toBe(200)
  })

  it.each([
    ['sem orderId', { decisao: 'aprovar' }],
    ['decisão desconhecida', { orderId: 'o1', decisao: 'talvez' }],
    ['JSON inválido', 'invalido'],
  ])('400: %s', async (_n, corpo) => {
    expect((await POST(req(corpo))).status).toBe(400)
  })
})

describe('POST /api/admin/devolucao — estado do pedido', () => {
  it('500 se não conseguir ler o pedido', async () => {
    fake.estado.resultados['orders.select'] = { error: { message: 'down' } }
    expect((await POST(req(aprovar))).status).toBe(500)
    expect(refunds).toHaveLength(0)
  })

  it('404 se não existir', async () => {
    fake.estado.resultados['orders.select'] = { data: null }
    expect((await POST(req(aprovar))).status).toBe(404)
  })

  it.each(['none', 'approved', 'rejected', 'refunded'])(
    '409 se a devolução está "%s" (evita estornar duas vezes)',
    async (status) => {
      fake.estado.resultados['orders.select'] = { data: { ...PEDIDO, return_status: status } }
      expect((await POST(req(aprovar))).status).toBe(409)
      expect(refunds).toHaveLength(0)
      expect(fake.estado.rpcs).toHaveLength(0)
    }
  )
})

describe('POST /api/admin/devolucao — recusar', () => {
  it('fecha o pedido com a nota, grava o autor e não mexe em dinheiro', async () => {
    const r = await POST(req(recusar))
    expect(await r.json()).toEqual({ status: 'rejected' })
    expect(rpc('resolve_product_return')?.args).toEqual({ p_order_id: 'o1', p_aprovar: false, p_note: 'fora do prazo' })
    expect(autorGravado()?.args).toEqual({ return_reviewed_by: 'adm1' })
    expect(refunds).toHaveLength(0)
  })

  it('sem nota manda null', async () => {
    await POST(req({ orderId: 'o1', decisao: 'recusar' }))
    expect(rpc('resolve_product_return')?.args).toMatchObject({ p_note: null })
  })

  it('500 se a recusa não for registrada', async () => {
    fake.estado.resultadosRpc.resolve_product_return = { error: { message: 'boom' } }
    expect((await POST(req(recusar))).status).toBe(500)
  })

  it('falha ao gravar o autor não derruba a recusa', async () => {
    fake.estado.resultados['orders.update'] = { error: { message: 'down' } }
    const r = await POST(req(recusar))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ status: 'rejected' })
  })
})

describe('POST /api/admin/devolucao — aprovar', () => {
  it('estorna no Stripe o total do pedido (com frete) e baixa o pedido', async () => {
    const r = await POST(req(aprovar))
    expect(await r.json()).toEqual({ status: 'refunded' })
    expect(refunds).toEqual([{ payment_intent: 'pi_1' }])
    expect(rpc('resolve_product_return')?.args).toEqual({
      p_order_id: 'o1', p_aprovar: true, p_amount: 123.4, p_note: 'produto voltou',
    })
    expect(autorGravado()?.args).toEqual({ return_reviewed_by: 'adm1' })
  })

  it('503 sem STRIPE_SECRET_KEY, antes de baixar o pedido', async () => {
    delete process.env.STRIPE_SECRET_KEY
    expect((await POST(req(aprovar))).status).toBe(503)
    expect(rpc('resolve_product_return')).toBeUndefined()
  })

  it('gateway recusando: 502 e o pedido segue aberto', async () => {
    refundsCreate = async () => { throw Object.assign(new Error('x'), { code: 'card_declined' }) }
    const r = await POST(req(aprovar))
    expect(r.status).toBe(502)
    expect(await r.json()).toEqual({ erro: 'O gateway recusou o estorno.' })
    expect(rpc('resolve_product_return')).toBeUndefined()
  })

  it('charge_already_refunded segue e fecha o pedido (clique duplo / painel do Stripe)', async () => {
    refundsCreate = async () => { throw Object.assign(new Error('x'), { code: 'charge_already_refunded' }) }
    const r = await POST(req(aprovar))
    expect(r.status).toBe(200)
    expect(rpc('resolve_product_return')).toBeDefined()
  })

  it('pedido sem payment_intent ou de valor zero só é baixado, sem Stripe', async () => {
    fake.estado.resultados['orders.select'] = { data: { ...PEDIDO, stripe_payment_intent_id: null } }
    expect((await POST(req(aprovar))).status).toBe(200)
    fake.estado.resultados['orders.select'] = { data: { ...PEDIDO, total: 0 } }
    expect((await POST(req(aprovar))).status).toBe(200)
    expect(refunds).toHaveLength(0)
  })

  it('dinheiro devolvido mas baixa falhou: 500 com aviso e log, sem gravar autor', async () => {
    fake.estado.resultadosRpc.resolve_product_return = { error: { message: 'boom' } }
    const r = await POST(req(aprovar))
    expect(r.status).toBe(500)
    expect(await r.json()).toEqual({ erro: 'Estorno feito no gateway, mas o pedido não foi baixado.' })
    expect(console.error).toHaveBeenCalled()
    expect(autorGravado()).toBeUndefined()
  })

  it('falha ao gravar o autor não derruba um estorno já feito', async () => {
    fake.estado.resultados['orders.update'] = { error: { message: 'down' } }
    const r = await POST(req(aprovar))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ status: 'refunded' })
  })
})
