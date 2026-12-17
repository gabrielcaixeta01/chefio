/**
 * Supabase falso para testar route handlers sem banco.
 *
 * O builder é encadeável e registra as escritas; o resultado de cada consulta
 * vem de `resultados["tabela.operacao"]` (operacao = select | insert | update |
 * delete) e o de cada RPC de `resultadosRpc[nome]`. O que o teste não
 * configurar devolve `{ data: null, error: null }`, o que é "sem linha".
 */
export type Resultado = {
  data?: unknown
  count?: number | null
  error?: { code?: string; message?: string } | null
}

export function criarSupabaseFalso() {
  const estado = {
    escritas: [] as { tabela: string; op: string; args: unknown }[],
    rpcs: [] as { nome: string; args: unknown }[],
    resultados: {} as Record<string, Resultado>,
    resultadosRpc: {} as Record<string, Resultado>,
    usuario: null as { id: string } | null,
  }

  function builder(tabela: string) {
    let op = 'select'
    const resolver = () => {
      const r = estado.resultados[`${tabela}.${op}`] ?? {}
      return Promise.resolve({ data: r.data ?? null, count: r.count ?? null, error: r.error ?? null })
    }
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'not', 'is', 'in']) b[m] = () => b
    for (const m of ['insert', 'update', 'delete']) {
      b[m] = (args?: unknown) => {
        op = m
        estado.escritas.push({ tabela, op: m, args })
        return b
      }
    }
    b.maybeSingle = resolver
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => resolver().then(ok, ko)
    return b
  }

  const client = {
    from: builder,
    rpc: (nome: string, args: unknown) => {
      estado.rpcs.push({ nome, args })
      const r = estado.resultadosRpc[nome] ?? {}
      return Promise.resolve({ data: r.data ?? null, error: r.error ?? null })
    },
    auth: { getUser: async () => ({ data: { user: estado.usuario } }) },
  }

  function limpar() {
    estado.escritas.length = 0
    estado.rpcs.length = 0
    estado.resultados = {}
    estado.resultadosRpc = {}
    estado.usuario = null
  }

  return { client, estado, limpar }
}
