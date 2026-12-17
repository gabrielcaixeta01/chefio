import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { criarSupabaseFalso } from '@/tests/fake-supabase'

const fake = criarSupabaseFalso()
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => fake.client,
  createAdminClient: () => fake.client,
}))

// Stripe falso: captura os parâmetros da sessão e devolve o que o teste mandar.
let paramsDaSessao: Record<string, any> | null = null
let sessaoStripe: () => Promise<{ url: string | null }> = async () => ({ url: 'https://checkout.stripe.test/s1' })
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

const HOST = 'http://localhost'
function req(campos: Record<string, string> = { courseId: 'c1' }, headers: Record<string, string> = {}) {
  const form = new FormData()
  for (const [k, v] of Object.entries(campos)) form.set(k, v)
  return {
    url: `${HOST}/api/stripe/checkout`,
    headers: new Headers({ host: 'localhost', origin: HOST, ...headers }),
    formData: async () => form,
  } as unknown as NextRequest
}
const destino = (r: Response) => r.headers.get('location')

const CURSO = { id: 'c1', title: 'Pão', slug: 'pao', price: 100, teacher_id: 't1' }

beforeEach(() => {
  fake.limpar()
  paramsDaSessao = null
  sessaoStripe = async () => ({ url: 'https://checkout.stripe.test/s1' })
  fake.estado.usuario = { id: 's1' }
  fake.estado.resultados['courses.select'] = { data: CURSO }
  process.env.STRIPE_SECRET_KEY = 'sk_test'
  process.env.NEXT_PUBLIC_APP_URL = 'https://chefio.test'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('checkout de curso — guardas', () => {
  it('rejeita origem de outro site (CSRF)', async () => {
    const r = await POST(req({ courseId: 'c1' }, { origin: 'https://evil.com' }))
    expect(destino(r)).toContain('/cursos?erro=curso_invalido')
    expect(paramsDaSessao).toBeNull()
  })

  it('manda quem não está logado para /login', async () => {
    fake.estado.usuario = null
    expect(destino(await POST(req()))).toBe(`${HOST}/login`)
  })

  it('sem courseId volta para a lista com erro', async () => {
    expect(destino(await POST(req({})))).toContain('erro=curso_invalido')
  })

  it('curso inexistente, não aprovado ou arquivado', async () => {
    fake.estado.resultados['courses.select'] = { data: null }
    expect(destino(await POST(req()))).toContain('erro=curso_indisponivel')
  })

  it('professor não compra o próprio curso', async () => {
    fake.estado.usuario = { id: 't1' }
    expect(destino(await POST(req()))).toContain('/professor/cursos/c1')
    expect(paramsDaSessao).toBeNull()
  })

  it('já matriculado vai direto para o curso, sem cobrar', async () => {
    fake.estado.resultados['enrollments.select'] = { data: { id: 'e1' } }
    expect(destino(await POST(req()))).toContain('/aluno/cursos/pao')
    expect(paramsDaSessao).toBeNull()
  })

  it('falha ao ler a matrícula existente não segue para cobrança', async () => {
    fake.estado.resultados['enrollments.select'] = { error: { message: 'down' } }
    expect(destino(await POST(req()))).toContain('erro=matricula_falhou')
    expect(paramsDaSessao).toBeNull()
  })

  it('sem STRIPE_SECRET_KEY avisa em vez de estourar', async () => {
    delete process.env.STRIPE_SECRET_KEY
    expect(destino(await POST(req()))).toContain('erro=stripe_nao_configurado')
  })
})

describe('checkout de curso — gratuito', () => {
  beforeEach(() => {
    fake.estado.resultados['courses.select'] = { data: { ...CURSO, price: 0 } }
  })

  it('matricula direto, sem Stripe', async () => {
    const r = await POST(req())
    expect(destino(r)).toContain('/aluno/cursos/pao')
    expect(fake.estado.escritas.find((e) => e.tabela === 'enrollments')?.args).toMatchObject({
      student_id: 's1', course_id: 'c1', amount_paid: 0,
    })
    expect(paramsDaSessao).toBeNull()
  })

  it('duplo clique (23505) reativa e segue para o curso', async () => {
    fake.estado.resultados['enrollments.insert'] = { error: { code: '23505' } }
    expect(destino(await POST(req()))).toContain('/aluno/cursos/pao')
    expect(fake.estado.escritas.some((e) => e.tabela === 'enrollments' && e.op === 'update')).toBe(true)
  })

  it('outro erro de gravação volta com erro', async () => {
    fake.estado.resultados['enrollments.insert'] = { error: { code: '42501' } }
    expect(destino(await POST(req()))).toContain('erro=matricula_falhou')
  })
})

describe('checkout de curso — pago', () => {
  it('cria sessão com valor, metadata e URLs corretos, e redireciona', async () => {
    const r = await POST(req())
    expect(destino(r)).toBe('https://checkout.stripe.test/s1')
    expect(paramsDaSessao).toMatchObject({
      mode: 'payment',
      allowed_payment_method_types: ['card'],
      line_items: [{ price_data: { currency: 'brl', unit_amount: 10000 }, quantity: 1 }],
      metadata: { courseId: 'c1', studentId: 's1', teacherId: 't1', couponId: '', discountAmount: '0.00' },
      success_url: 'https://chefio.test/aluno/cursos/pao?success=true',
      cancel_url: 'https://chefio.test/curso/pao',
    })
  })

  it('sem conta Connect não faz split', async () => {
    await POST(req())
    expect(paramsDaSessao?.payment_intent_data).toBeUndefined()
  })

  it('com conta Connect: taxa = cobrado - parte do professor (comissão padrão 15%)', async () => {
    fake.estado.resultados['teacher_profiles.select'] = { data: { stripe_account_id: 'acct_1', commission_rate: null } }
    await POST(req())
    expect(paramsDaSessao?.payment_intent_data).toEqual({
      application_fee_amount: 1500,
      transfer_data: { destination: 'acct_1' },
    })
  })

  it('usa a comissão do professor quando existe', async () => {
    fake.estado.resultados['teacher_profiles.select'] = { data: { stripe_account_id: 'acct_1', commission_rate: 30 } }
    await POST(req())
    expect(paramsDaSessao?.payment_intent_data.application_fee_amount).toBe(3000)
  })

  it('falha ao ler o perfil do professor aborta (não vende sem split)', async () => {
    fake.estado.resultados['teacher_profiles.select'] = { error: { message: 'down' } }
    expect(destino(await POST(req()))).toContain('erro=matricula_falhou')
    expect(paramsDaSessao).toBeNull()
  })

  it('Stripe recusando a sessão vira redirect com erro, não 500', async () => {
    sessaoStripe = async () => { throw new Error('stripe down') }
    expect(destino(await POST(req()))).toContain('erro=matricula_falhou')
  })

  it('sessão sem url também vira erro', async () => {
    sessaoStripe = async () => ({ url: null })
    expect(destino(await POST(req()))).toContain('erro=matricula_falhou')
  })
})

describe('checkout de curso — cupom', () => {
  const cupom = (extra: object = {}) => ({
    data: { id: 'cp1', discount_percent: 10, course_id: null, max_redemptions: null, redemptions: 0, expires_at: null, ...extra },
  })
  const comCupom = () => req({ courseId: 'c1', cupom: ' promo10 ' })

  it('aplica o desconto no valor cobrado e registra na metadata', async () => {
    fake.estado.resultados['coupons.select'] = cupom()
    await POST(comCupom())
    expect(paramsDaSessao?.line_items[0].price_data.unit_amount).toBe(9000)
    expect(paramsDaSessao?.metadata).toMatchObject({ couponId: 'cp1', discountAmount: '10.00' })
  })

  it('o desconto sai da plataforma: parte do professor segue sobre o preço cheio', async () => {
    fake.estado.resultados['coupons.select'] = cupom()
    fake.estado.resultados['teacher_profiles.select'] = { data: { stripe_account_id: 'acct_1', commission_rate: 15 } }
    await POST(comCupom())
    // cobrado 9000, professor 8500 → taxa 500
    expect(paramsDaSessao?.payment_intent_data.application_fee_amount).toBe(500)
  })

  it.each([
    ['inexistente ou inativo', { data: null }],
    ['de outro curso', cupom({ course_id: 'outro' })],
    ['expirado', cupom({ expires_at: '2020-01-01T00:00:00Z' })],
    ['esgotado', cupom({ max_redemptions: 5, redemptions: 5 })],
  ])('rejeita cupom %s', async (_nome, resultado) => {
    fake.estado.resultados['coupons.select'] = resultado as { data: unknown }
    expect(destino(await POST(comCupom()))).toContain('erro=cupom_invalido')
    expect(paramsDaSessao).toBeNull()
  })

  it('aceita cupom específico do próprio curso', async () => {
    fake.estado.resultados['coupons.select'] = cupom({ course_id: 'c1' })
    expect(destino(await POST(comCupom()))).toBe('https://checkout.stripe.test/s1')
  })

  it('erro ao ler cupom não segue sem desconto', async () => {
    fake.estado.resultados['coupons.select'] = { error: { message: 'down' } }
    expect(destino(await POST(comCupom()))).toContain('erro=matricula_falhou')
    expect(paramsDaSessao).toBeNull()
  })

  it('desconto maior que a comissão (taxa negativa) é recusado', async () => {
    fake.estado.resultados['coupons.select'] = cupom({ discount_percent: 50 })
    expect(destino(await POST(comCupom()))).toContain('erro=cupom_invalido')
    expect(paramsDaSessao).toBeNull()
  })

  it('cupom de 100% (abaixo de R$ 0,50) é recusado antes do Stripe', async () => {
    fake.estado.resultados['coupons.select'] = cupom({ discount_percent: 100 })
    expect(destino(await POST(comCupom()))).toContain('erro=cupom_invalido')
    expect(paramsDaSessao).toBeNull()
  })

  it('curso barato sem cupom abaixo de R$ 0,50 volta com erro genérico', async () => {
    fake.estado.resultados['courses.select'] = { data: { ...CURSO, price: 0.3 } }
    expect(destino(await POST(req()))).toContain('erro=matricula_falhou')
    expect(paramsDaSessao).toBeNull()
  })
})
