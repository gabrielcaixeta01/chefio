/**
 * `fetch` com prazo para os clients de servidor do Supabase.
 *
 * Sem isto, um Supabase lento (projeto acordando de pausa, instabilidade)
 * deixa toda página pendurada até o limite da Vercel — o middleware consulta
 * o Auth em todo request. Com o prazo, a chamada falha rápido e o código que
 * já trata `error` entra em ação.
 */
export function fetchComPrazo(ms = 8000): typeof fetch {
  return (input, init) => {
    const prazo = AbortSignal.timeout(ms)
    const signal =
      init?.signal && 'any' in AbortSignal
        ? (AbortSignal as unknown as { any: (s: AbortSignal[]) => AbortSignal }).any([init.signal, prazo])
        : (init?.signal ?? prazo)
    return fetch(input, { ...init, signal })
  }
}
