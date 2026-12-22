// Saved W-2s, through /api/v1/tax/w2s.
//
// The server stores each W-2 encrypted and needs two-factor sign-in to save or
// read one. Only the box amounts, the employer (name and number) and whose
// W-2 it is are sent - never a Social Security number.

import { getApiUrl } from './publicConfig'

export interface SavedW2Values {
  wages: number
  federalWithheld: number
  socialSecurityWages: number
  socialSecurityWithheld: number
  medicareWages: number
  medicareWithheld: number
  employer: string | null
  /** Only when the W-2 has them: box 7, box 12 codes TP and TT, and box b. */
  socialSecurityTips?: number
  codeTP?: number
  codeTT?: number
  ein?: string
  owner: 'taxpayer' | 'spouse'
}

export interface SavedW2 {
  id: string
  taxYear: number
  createdAt: string
  w2: SavedW2Values
}

export class TaxDocumentsError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, status: number, code: string) {
    super(message)
    this.name = 'TaxDocumentsError'
    this.status = status
    this.code = code
  }
}

const request = async <T,>(path: string, token: string, init: RequestInit = {}): Promise<T> => {
  let response: Response
  try {
    response = await fetch(getApiUrl(path), {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers || {}) },
    })
  } catch {
    throw new TaxDocumentsError('The server could not be reached. Check your connection and try again.', 0, 'NETWORK')
  }
  const json = await response.json().catch(() => null)
  if (!response.ok || !json || json.success === false) {
    const code = json?.error?.code || 'ERROR'
    const message =
      json?.error?.message ||
      (response.status >= 500 ? 'The server could not do that just now. Try again in a moment.' : 'That did not work.')
    throw new TaxDocumentsError(message, response.status, code)
  }
  return json.data as T
}

export const listSavedW2s = (token: string) => request<SavedW2[]>('/api/v1/tax/w2s', token)

export const saveW2 = (token: string, taxYear: number, w2: SavedW2Values) =>
  request<SavedW2>('/api/v1/tax/w2s', token, { method: 'POST', body: JSON.stringify({ taxYear, w2 }) })

export const deleteSavedW2 = (token: string, id: string) =>
  request<{ deleted: boolean }>(`/api/v1/tax/w2s/${encodeURIComponent(id)}`, token, { method: 'DELETE' })

/** The server says this account needs two-factor sign-in to keep tax documents. */
export const needsTwoFactor = (error: unknown) =>
  error instanceof TaxDocumentsError && error.code === 'TWO_FACTOR_REQUIRED'
