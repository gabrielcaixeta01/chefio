import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import { getAuthedUser, roleFromUser } from '@/lib/auth/session'
import { origemConfiavel } from '@/lib/auth/origem'

export async function POST(req: NextRequest) {
  // Defesa em profundidade contra CSRF (os cookies SameSite=Lax já cobrem o caso comum).
  if (!origemConfiavel(req)) {
    return NextResponse.json({ error: 'Origem não permitida.' }, { status: 403 })
  }

  if (!process.env.STRIPE_SECRET_KEY) {
    return NextResponse.json({ error: 'Stripe não configurado' }, { status: 503 })
  }

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

  const user = await getAuthedUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  if (roleFromUser(user) !== 'teacher') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const supabase = await createClient()

  const { data: teacherProfile, error: profileError } = await supabase
    .from('teacher_profiles')
    .select('stripe_account_id')
    .eq('user_id', user.id)
    .maybeSingle()

  // Sem esta checagem uma falha de leitura parece "sem conta conectada" e o
  // clique cria outra conta Express no Stripe.
  if (profileError) {
    console.error('Connect onboarding: perfil não lido:', profileError)
    return NextResponse.json({ error: 'Não foi possível ler o perfil.' }, { status: 500 })
  }

  let accountId = teacherProfile?.stripe_account_id

  if (!accountId) {
    let account: Stripe.Account
    try {
      account = await stripe.accounts.create({
        type: 'express',
        country: 'BR',
        capabilities: { transfers: { requested: true } },
      })
    } catch (e) {
      console.error('Connect onboarding: Stripe não criou a conta:', e)
      return NextResponse.json({ error: 'Não foi possível criar a conta no Stripe. Tente novamente.' }, { status: 502 })
    }
    accountId = account.id

    const { error: saveError } = await supabase
      .from('teacher_profiles')
      .update({ stripe_account_id: accountId })
      .eq('user_id', user.id)

    // Conta criada no Stripe e não gravada ficaria órfã; o próximo clique
    // criaria mais uma. O id vai pro log pra dar pra reaproveitar na mão.
    if (saveError) {
      console.error('Connect onboarding: conta não gravada:', accountId, saveError)
      return NextResponse.json({ error: 'Não foi possível salvar a conta.' }, { status: 500 })
    }
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  let accountLink: Stripe.AccountLink
  try {
    accountLink = await stripe.accountLinks.create({
      account: accountId,
      // Precisa ser uma página (GET), não a rota de API acima (só aceita POST) —
      // o Stripe redireciona o browser pra cá quando o link expira ou o professor
      // abandona o formulário antes de terminar.
      refresh_url: `${appUrl}/professor/onboarding`,
      return_url: `${appUrl}/api/stripe/connect/return`,
      type: 'account_onboarding',
    })
  } catch (e) {
    // A conta já está gravada: o próximo clique reaproveita em vez de criar outra.
    console.error('Connect onboarding: Stripe não gerou o link:', accountId, e)
    return NextResponse.json({ error: 'Não foi possível abrir o formulário do Stripe. Tente novamente.' }, { status: 502 })
  }

  return NextResponse.json({ url: accountLink.url })
}
