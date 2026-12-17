import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  diasRestantesDevolucao,
  diasRestantesReembolso,
  formatDuration,
  slugify,
  somarDiasUteis,
} from './utils'

describe('slugify', () => {
  it('remove acento, símbolos e colapsa espaços', () => {
    expect(slugify('  Pão de Queijo -- Mineiro! ')).toBe('pao-de-queijo-mineiro')
  })
})

describe('formatDuration', () => {
  it('escolhe a unidade', () => {
    expect(formatDuration(45)).toBe('45s')
    expect(formatDuration(125)).toBe('2min 5s')
    expect(formatDuration(3725)).toBe('1h 2min')
  })
})

describe('somarDiasUteis', () => {
  it('pula o fim de semana', () => {
    // sexta 2026-12-18 + 2 dias úteis = terça 2026-12-22
    const r = somarDiasUteis(new Date(2026, 11, 18, 12), 2)
    expect([r.getFullYear(), r.getMonth(), r.getDate()]).toEqual([2026, 11, 22])
  })
})

describe('janelas de prazo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-17T12:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('reembolso: 7 dias na matrícula, 0 depois de expirar', () => {
    expect(diasRestantesReembolso('2026-12-17T12:00:00Z')).toBe(7)
    expect(diasRestantesReembolso('2026-12-01T12:00:00Z')).toBe(0)
  })
  it('devolução: null sem entrega, contagem com entrega', () => {
    expect(diasRestantesDevolucao(null)).toBeNull()
    expect(diasRestantesDevolucao('2026-12-15T12:00:00Z')).toBe(5)
    expect(diasRestantesDevolucao('2026-11-01T12:00:00Z')).toBe(0)
  })
})
