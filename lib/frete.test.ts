import { describe, expect, it } from 'vitest'
import { cepValido, cotarFrete, formatarCep, normalizarCep } from './frete'

describe('cep', () => {
  it('normaliza só dígitos e corta em 8', () => {
    expect(normalizarCep('01310-100')).toBe('01310100')
    expect(normalizarCep('013101009999')).toBe('01310100')
  })
  it('valida só com 8 dígitos', () => {
    expect(cepValido('01310-100')).toBe(true)
    expect(cepValido('0131')).toBe(false)
  })
  it('formata com hífen', () => {
    expect(formatarCep('01310100')).toBe('01310-100')
    expect(formatarCep('013')).toBe('013')
  })
})

describe('cotarFrete', () => {
  it('devolve null com CEP incompleto', () => {
    expect(cotarFrete('0131', 1)).toBeNull()
  })
  it('cobra só a base para 1 item', () => {
    expect(cotarFrete('01310100', 1)).toMatchObject({ valor: 18.9, dias: 3 })
  })
  it('soma adicional a partir do 2º item', () => {
    expect(cotarFrete('01310100', 3)?.valor).toBe(27.9)
  })
  it('quantidade zero ou negativa não gera desconto', () => {
    expect(cotarFrete('01310100', 0)?.valor).toBe(18.9)
    expect(cotarFrete('01310100', -5)?.valor).toBe(18.9)
  })
  it('todo primeiro dígito tem faixa (entrega em todo o Brasil)', () => {
    for (let d = 0; d <= 9; d++) expect(cotarFrete(`${d}0000000`, 1)).not.toBeNull()
  })
})
