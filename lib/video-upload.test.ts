import { describe, expect, it } from 'vitest'
import { extensaoValida } from './video-upload'

describe('extensaoValida', () => {
  it('aceita extensões de vídeo, ignorando caixa', () => {
    expect(extensaoValida('aula.MP4')).toBe(true)
    expect(extensaoValida('a.b.webm')).toBe(true)
  })
  it('rejeita o resto', () => {
    expect(extensaoValida('script.exe')).toBe(false)
    expect(extensaoValida('mp4')).toBe(false)
    expect(extensaoValida('')).toBe(false)
  })
})
