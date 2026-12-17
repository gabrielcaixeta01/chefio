import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

const fake = criarSupabaseFalso()
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => fake.client }))

import { POST } from './route'

function req(corpo: unknown, headers: Record<string, string> = {}) {
  return {
    url: 'http://localhost/api/devolucao',
    headers: new Headers({ host: 'localhost', origin: 'http://localhost', ...headers }),
    json: async () => {
      if (corpo === 'invalido') throw new SyntaxError('bad json')
      return corpo
    },
  } as unknown as NextRequest
}

beforeEach(() => {
  fake.limpar()
  fake.estado.usuario = { id: 's1' }
})

describe('POST /api/devolucao', () => {
  it('403 para origem de outro site', async () => {
    expect((await POST(req({ orderId: 'o1' }, { origin: 'https://evil.com' }))).status).toBe(403)
    expect(fake.estado.rpcs).toHaveLength(0)
  })

  it('401 sem login', async () => {
    fake.estado.usuario = null
    expect((await POST(req({ orderId: 'o1' }))).status).toBe(401)
    expect(fake.estado.rpcs).toHaveLength(0)
  })

  it.each([['sem orderId', {}], ['JSON inválido', 'invalido']])('400: %s', async (_n, corpo) => {
    expect((await POST(req(corpo))).status).toBe(400)
    expect(fake.estado.rpcs).toHaveLength(0)
  })

  it('abre o pedido com a sessão do aluno e devolve requested', async () => {
    const r = await POST(req({ orderId: 'o1', motivo: 'veio quebrado' }))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ status: 'requested' })
    expect(fake.estado.rpcs).toEqual([
      { nome: 'request_product_return', args: { p_order_id: 'o1', p_reason: 'veio quebrado' } },
    ])
  })

  it('motivo ausente vira string vazia', async () => {
    await POST(req({ orderId: 'o1' }))
    expect(fake.estado.rpcs[0].args).toMatchObject({ p_reason: '' })
  })

  it('devolve com 400 a mensagem da regra (prazo, dono, pedido único)', async () => {
    fake.estado.resultadosRpc.request_product_return = { error: { message: 'O prazo de 7 dias já passou.' } }
    const r = await POST(req({ orderId: 'o1' }))
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ erro: 'O prazo de 7 dias já passou.' })
  })
})
