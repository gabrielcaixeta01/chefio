import { describe, expect, it } from 'vitest'
import type { NextRequest } from 'next/server'
import { origemConfiavel } from './origem'

const req = (headers: Record<string, string>) =>
  ({ headers: new Headers(headers) }) as unknown as NextRequest

describe('origemConfiavel', () => {
  it('aceita Origin igual ao host', () => {
    expect(origemConfiavel(req({ origin: 'https://chefio.app', host: 'chefio.app' }))).toBe(true)
  })
  it('prefere x-forwarded-host', () => {
    expect(
      origemConfiavel(req({ origin: 'https://chefio.app', host: 'internal', 'x-forwarded-host': 'chefio.app' }))
    ).toBe(true)
  })
  it('rejeita Origin de outro site', () => {
    expect(origemConfiavel(req({ origin: 'https://evil.com', host: 'chefio.app' }))).toBe(false)
  })
  it('rejeita Origin malformado', () => {
    expect(origemConfiavel(req({ origin: 'not a url', host: 'chefio.app' }))).toBe(false)
  })
  it('sem Origin: passa, exceto cross-site', () => {
    expect(origemConfiavel(req({ host: 'chefio.app' }))).toBe(true)
    expect(origemConfiavel(req({ host: 'chefio.app', 'sec-fetch-site': 'cross-site' }))).toBe(false)
  })
})
