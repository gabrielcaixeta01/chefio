import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createHash } from 'crypto'
import { sincronizarVideoDaAula } from '@/lib/bunny'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const lessonId = req.nextUrl.searchParams.get('lessonId')
  if (!lessonId) return NextResponse.json({ error: 'Missing lessonId' }, { status: 400 })

  // Fetch lesson + course
  const { data: lesson, error: aulaErro } = await supabase
    .from('lessons')
    .select('id, bunny_video_id, video_status, is_free_preview, course_id, courses!inner(id, status)')
    .eq('id', lessonId)
    .single()

  // PGRST116 = nenhuma linha (404 legítimo). Outro erro é falha de banco: 404
  // faria o player dizer "sem vídeo" para quem tem acesso.
  if (aulaErro && aulaErro.code !== 'PGRST116') {
    console.error('[bunny/signed-url] aula não lida:', aulaErro)
    return NextResponse.json({ error: 'Não foi possível carregar a aula.' }, { status: 500 })
  }

  if (!lesson || !lesson.bunny_video_id) {
    return NextResponse.json({ error: 'Lesson not found or no video' }, { status: 404 })
  }

  const course = (lesson as any).courses

  // Free preview: skip enrollment check
  if (!lesson.is_free_preview) {
    const { data: enrollment, error: enrollmentErro } = await supabase
      .from('enrollments')
      .select('id')
      .eq('student_id', user.id)
      .eq('course_id', lesson.course_id)
      // Reembolsada não dá mais URL de vídeo (decisão 2.3).
      .is('refunded_at', null)
      .maybeSingle()

    // Erro de banco não é "não matriculado": 403 faria o player mostrar
    // "sem acesso" para quem pagou.
    if (enrollmentErro) {
      console.error('[bunny/signed-url] matrícula não lida:', enrollmentErro)
      return NextResponse.json({ error: 'Não foi possível verificar o acesso.' }, { status: 500 })
    }

    if (!enrollment) {
      // Check if user is the teacher
      const { data: courseOwner, error: ownerErro } = await supabase
        .from('courses')
        .select('teacher_id')
        .eq('id', lesson.course_id)
        .single()

      if (ownerErro) {
        console.error('[bunny/signed-url] curso não lido:', ownerErro)
        return NextResponse.json({ error: 'Não foi possível verificar o acesso.' }, { status: 500 })
      }

      if (courseOwner?.teacher_id !== user.id) {
        return NextResponse.json({ error: 'Not enrolled' }, { status: 403 })
      }
    }
  }

  // Autorizado, mas o vídeo pode ainda não existir de verdade: subindo,
  // codificando ou quebrado. Dizer isso é melhor que entregar um iframe com a
  // tela de erro do Bunny dentro. Quando o status gravado não é `ready`,
  // reconsulta o Bunny — cobre o webhook que não chegou.
  let status: string = lesson.video_status
  let progresso = 0
  if (status !== 'ready') {
    const atual = await sincronizarVideoDaAula(lesson.id, lesson.bunny_video_id)
    if (atual) {
      status = atual.status
      progresso = atual.progresso
    }
  }
  if (status !== 'ready') {
    return NextResponse.json({ status, progresso }, { status: 202 })
  }

  const libraryId = process.env.BUNNY_STREAM_LIBRARY_ID
  const tokenAuthKey = process.env.BUNNY_STREAM_TOKEN_AUTH_KEY

  if (!libraryId || !tokenAuthKey) {
    return NextResponse.json({ error: 'Bunny.net não configurado' }, { status: 503 })
  }

  // Token authentication do Bunny Stream: sha256(securityKey + videoId + expires),
  // hash simples (não HMAC). Precisa de "Token Authentication" habilitado na
  // library do Bunny Stream, com essa mesma chave em BUNNY_STREAM_TOKEN_AUTH_KEY.
  const videoId = lesson.bunny_video_id
  // 1h: o token só vale para abrir o player; mais que isso só alonga a janela
  // em que o link copiado funciona em outro aparelho (decisão 3.6).
  const expiresAt = Math.floor(Date.now() / 1000) + 3600
  const token = createHash('sha256')
    .update(`${tokenAuthKey}${videoId}${expiresAt}`)
    .digest('hex')

  // URL de embed do player (iframe), não a de CDN direta.
  const signedUrl = `https://iframe.mediadelivery.net/embed/${libraryId}/${videoId}?token=${token}&expires=${expiresAt}`

  return NextResponse.json({ status: 'ready', signedUrl })
}
