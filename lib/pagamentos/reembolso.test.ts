import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

let refundsCreate: (params: { payment_intent: string }) => Promise<unknown>
const chamadasStripe: { payment_intent: string }[] = []
vi.mock('stripe', () => ({
  default: class {
    refunds = {
      create: async (params: { payment_intent: string }) => {
        chamadasStripe.push(params)
        return refundsCreate(params)
      },
    }
  },
}))

import { executarReembolso, progressoDoAluno, reembolsoEhAutomatico } from './reembolso'

const fake = criarSupabaseFalso()
const admin = fake.client as unknown as SupabaseClient<never>
const MATRICULA = { id: 'e1', amount_paid: 85, stripe_payment_intent_id: 'pi_1' }
const rpcRefund = () => fake.estado.rpcs.find((r) => r.nome === 'process_refund')

beforeEach(() => {
  fake.limpar()
  chamadasStripe.length = 0
  refundsCreate = async () => ({ id: 're_1' })
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('reembolsoEhAutomatico', () => {
  it('automático até 30% inclusive, fila do admin acima', () => {
    expect(reembolsoEhAutomatico(0)).toBe(true)
    expect(reembolsoEhAutomatico(30)).toBe(true)
    expect(reembolsoEhAutomatico(31)).toBe(false)
  })
})

describe('progressoDoAluno', () => {
  it('curso sem aulas conta como 0% (não bloqueia o automático)', async () => {
    fake.estado.resultados['lessons.select'] = { data: [] }
    expect(await progressoDoAluno(admin, 's1', 'c1')).toBe(0)
    expect(fake.estado.resultados['lesson_progress.select']).toBeUndefined()
  })

  it('arredonda o percentual de aulas concluídas', async () => {
    fake.estado.resultados['lessons.select'] = { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }
    fake.estado.resultados['lesson_progress.select'] = { count: 1 }
    expect(await progressoDoAluno(admin, 's1', 'c1')).toBe(33)
  })

  it('count nulo vale zero', async () => {
    fake.estado.resultados['lessons.select'] = { data: [{ id: 'a' }] }
    expect(await progressoDoAluno(admin, 's1', 'c1')).toBe(0)
  })

  it('lança em vez de devolver 0 quando a leitura falha', async () => {
    fake.estado.resultados['lessons.select'] = { error: { message: 'down' } }
    await expect(progressoDoAluno(admin, 's1', 'c1')).rejects.toBeTruthy()

    fake.estado.resultados['lessons.select'] = { data: [{ id: 'a' }] }
    fake.estado.resultados['lesson_progress.select'] = { error: { message: 'down' } }
    await expect(progressoDoAluno(admin, 's1', 'c1')).rejects.toBeTruthy()
  })
})

describe('executarReembolso', () => {
  it('devolve no Stripe (sem reverse_transfer) e baixa a matrícula com clawback', async () => {
    expect(await executarReembolso(admin, MATRICULA)).toEqual({ ok: true })
    expect(chamadasStripe).toEqual([{ payment_intent: 'pi_1' }])
    expect(rpcRefund()?.args).toEqual({
      p_enrollment_id: 'e1', p_amount: 85, p_clawback: true, p_status: 'refunded',
    })
  })

  it('chargeback: sem clawback e com o status informado', async () => {
    await executarReembolso(admin, MATRICULA, { clawback: false, status: 'chargeback' })
    expect(rpcRefund()?.args).toMatchObject({ p_clawback: false, p_status: 'chargeback' })
  })

  it('matrícula grátis não passa pelo Stripe, mas é baixada', async () => {
    expect(await executarReembolso(admin, { ...MATRICULA, amount_paid: 0 })).toEqual({ ok: true })
    expect(chamadasStripe).toHaveLength(0)
    expect(rpcRefund()?.args).toMatchObject({ p_amount: 0 })
  })

  it('sem payment_intent (ex.: matrícula manual) também só baixa', async () => {
    await executarReembolso(admin, { ...MATRICULA, stripe_payment_intent_id: null })
    expect(chamadasStripe).toHaveLength(0)
    expect(rpcRefund()).toBeDefined()
  })

  it('sem STRIPE_SECRET_KEY falha antes de baixar a matrícula', async () => {
    delete process.env.STRIPE_SECRET_KEY
    const r = await executarReembolso(admin, MATRICULA)
    expect(r).toMatchObject({ ok: false })
    expect(rpcRefund()).toBeUndefined()
  })

  it('gateway recusando não baixa a matrícula', async () => {
    refundsCreate = async () => { throw Object.assign(new Error('x'), { code: 'card_declined' }) }
    expect(await executarReembolso(admin, MATRICULA)).toEqual({ ok: false, erro: 'O gateway recusou o reembolso.' })
    expect(rpcRefund()).toBeUndefined()
  })

  it('charge_already_refunded segue e baixa a matrícula (clique duplo / painel do Stripe)', async () => {
    refundsCreate = async () => { throw Object.assign(new Error('x'), { code: 'charge_already_refunded' }) }
    expect(await executarReembolso(admin, MATRICULA)).toEqual({ ok: true })
    expect(rpcRefund()).toBeDefined()
  })

  it('dinheiro devolvido mas process_refund falhou: avisa e deixa rastro no log', async () => {
    fake.estado.resultadosRpc.process_refund = { error: { message: 'boom' } }
    const r = await executarReembolso(admin, MATRICULA)
    expect(r).toEqual({ ok: false, erro: 'Reembolso feito no gateway, mas a matrícula não foi baixada.' })
    expect(console.error).toHaveBeenCalled()
  })
})
