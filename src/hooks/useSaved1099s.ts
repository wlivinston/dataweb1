import { useCallback, useEffect, useState } from 'react'
import { deleteSaved1099, listSaved1099s, needsTwoFactor, save1099, TaxDocumentsError, type Saved1099, type Saved1099Values } from '@/lib/taxDocuments'

const reason = (error: unknown, otherwise: string) => (error instanceof Error ? error.message : otherwise)

/** The signed-in user's saved 1099s. `token` is null until sign-in is complete. */
export function useSaved1099s(token: string | null) {
  const [list, setList] = useState<Saved1099[] | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'needs-2fa' | 'error'>('loading')
  const [problem, setProblem] = useState('')
  const [round, setRound] = useState(0)

  useEffect(() => {
    if (!token) {
      setList(null)
      setState('loading')
      return
    }
    // A slow answer for an earlier sign-in must not replace a newer one.
    let current = true
    listSaved1099s(token)
      .then(found => { if (current) { setList(found); setState('ready') } })
      .catch(error => {
        if (!current) return
        setList(null)
        setState(needsTwoFactor(error) ? 'needs-2fa' : 'error')
        setProblem(reason(error, 'Your saved 1099s could not be loaded.'))
      })
    return () => { current = false }
  }, [token, round])

  const refresh = useCallback(() => setRound(n => n + 1), [])

  /** Saves, then removes the copy it replaces. `kept`: that copy is still there. */
  const save = useCallback(async (year: number, form: Saved1099Values, replaces?: string) => {
    if (!token) throw new Error('Sign in to save this form.')
    const doc = await save1099(token, year, form)
    let kept = false
    if (replaces) {
      await deleteSaved1099(token, replaces).catch(error => { kept = !(error instanceof TaxDocumentsError && error.status === 404) })
    }
    refresh()
    return { doc, kept }
  }, [token, refresh])

  const remove = useCallback(async (id: string) => {
    if (!token) return
    await deleteSaved1099(token, id)
    refresh()
  }, [token, refresh])

  return { list, state, problem, save, remove }
}
