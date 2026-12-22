import { afterEach, describe, expect, it, vi } from 'vitest'
import { listSavedW2s, needsTwoFactor, saveW2, TaxDocumentsError } from '../taxDocuments'

const reply = (status: number, body: unknown) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }))

afterEach(() => vi.restoreAllMocks())

describe('the saved-W-2 client', () => {
  it('sends only the W-2 fields, with the bearer token', async () => {
    const fetchMock = reply(201, { success: true, data: { id: 'd1' } })
    await saveW2('tok', 2025, {
      wages: 1, federalWithheld: 2, socialSecurityWages: 3, socialSecurityWithheld: 4,
      medicareWages: 5, medicareWithheld: 6, employer: 'Acme', owner: 'taxpayer',
    })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/api/v1/tax/w2s')
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(Object.keys(JSON.parse(String(init!.body)).w2).sort()).toEqual(
      ['employer', 'federalWithheld', 'medicareWages', 'medicareWithheld', 'owner', 'socialSecurityWages', 'socialSecurityWithheld', 'wages']
    )
  })

  it('recognises the two-factor refusal', async () => {
    reply(403, { success: false, error: { code: 'TWO_FACTOR_REQUIRED', message: 'Turn on two-factor sign-in' } })
    const error = await listSavedW2s('tok').catch(e => e)
    expect(error).toBeInstanceOf(TaxDocumentsError)
    expect(needsTwoFactor(error)).toBe(true)
    expect(error.message).toBe('Turn on two-factor sign-in')
  })

  it('passes the server\'s reason through, and says something useful when there is none', async () => {
    reply(503, { success: false, error: { code: 'ENCRYPTION_UNAVAILABLE', message: 'encryption is not configured' } })
    expect((await listSavedW2s('tok').catch(e => e)).message).toBe('encryption is not configured')
    vi.restoreAllMocks()
    reply(502, null)
    const error = await listSavedW2s('tok').catch(e => e)
    expect([error.status, needsTwoFactor(error)]).toEqual([502, false])
    expect(error.message).toContain('Try again')
  })

  it('a network failure is reported as such', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    expect((await listSavedW2s('tok').catch(e => e)).code).toBe('NETWORK')
  })
})
