import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
import { BOXES_1099 } from '../tax/f1099Boxes'
import {
  contentOf, draftFrom, draftFromSaved, FORM_1099, hasBlockingBox, notChecked, otherBoxNotes, sameForm, savedNow, statementsFrom, toSave,
  type Form1099Draft, type Form1099Kind,
} from '../tax/investmentDrafts'
import { deleteSaved1099, listSaved1099s, save1099, type Saved1099 } from '../taxDocuments'

const server = createRequire(import.meta.url)('../../../backend/modules/tax/form1099Boxes.js') as Record<Form1099Kind, { amounts: string[]; others: string[] }>

const form = (draft: Form1099Draft) => {
  const result = toSave(draft)
  if (result.ok === false) throw new Error(result.problem)
  return result.form
}
const uploaded = (): Form1099Draft => {
  const card = draftFrom(1, {
    kind: 'dividends', payer: 'Bay Street Brokerage LLC', boxes: { ordinary: 37454.28, qualified: 26450.37 }, unread: ['exemptInterest'], notes: [],
    others: [{ box: '2b', effect: 'blocks', value: 65.99 }, { box: '2d', effect: 'blocks', value: null }, { box: '5', effect: 'lowers', value: 12 }],
  }, { file: 'a.pdf', source: 'PDF', year: 2025, notes: [], snippets: {} })
  return { ...card, boxes: { ...card.boxes, exemptInterest: '749.68' }, fill: { ...card.fill!, confirmedFor: 2025 } }
}
const stored = (draft: Form1099Draft, taxYear = 2025): Saved1099 => ({ id: 'doc-1', taxYear, createdAt: '', form: form(draft) })

afterEach(() => vi.restoreAllMocks())

describe('saved 1099s', () => {
  it.each(['interest', 'dividends'] as const)('the server keeps exactly the boxes of the %s form', kind => {
    expect(server[kind].amounts).toEqual(FORM_1099[kind].boxes.map(b => b.key))
    expect(server[kind].others).toEqual(BOXES_1099[kind].filter(b => b.effect).map(b => b.box))
  })

  it('a form comes back counting the same, with every box that matters to the Form 1040', () => {
    const before = uploaded()
    const after = draftFromSaved(7, stored(before))
    expect(statementsFrom([after])).toEqual(statementsFrom([before]))
    expect(otherBoxNotes(after)).toEqual(otherBoxNotes(before))
    expect(hasBlockingBox([after])).toBe(true)
    expect(sameForm(before, after)).toBe(true)
    expect(form(after)).toEqual(form(before))
  })

  it('counts only for the year it was saved for, until the user says otherwise', () => {
    const card = draftFromSaved(7, stored(uploaded(), 2025))
    expect([notChecked(card, 2025), notChecked(card, 2026)]).toEqual([false, true])
    expect(notChecked({ ...card, fill: { ...card.fill!, confirmedFor: 2026 } }, 2026)).toBe(false)
  })

  it('knows when the card no longer matches the account', () => {
    const card = draftFromSaved(7, stored(uploaded()))
    expect([savedNow(card, 2025), savedNow(card, 2026), savedNow(uploaded(), 2025)]).toEqual([true, false, false])
    expect(savedNow({ ...card, boxes: { ...card.boxes, ordinary: '37454.28' } }, 2025)).toBe(true)
    expect(savedNow({ ...card, boxes: { ...card.boxes, ordinary: '37,454.29' } }, 2025)).toBe(false)
    expect(savedNow({ ...card, payer: 'Other' }, 2025)).toBe(false)
  })

  it('two forms that differ only in another box are not the same', () => {
    const a = form(uploaded())
    expect(contentOf({ ...a, others: [...a.others].reverse() })).toBe(contentOf(a))
    expect(contentOf({ ...a, others: a.others.slice(1) })).not.toBe(contentOf(a))
    expect(contentOf({ ...a, others: a.others.map(o => ({ ...o, value: o.value ?? 5 })) })).not.toBe(contentOf(a))
  })

  it('does not save an empty form, or a box that is not an amount', () => {
    const typed = (boxes: Record<string, string>): Form1099Draft => ({ id: 1, kind: 'interest', payer: 'Bank', boxes })
    expect(toSave(typed({}))).toMatchObject({ ok: false, problem: expect.stringContaining('Fill in') })
    expect(toSave(typed({ interest: '12a' }))).toMatchObject({ ok: false, problem: expect.stringContaining('Box 1 ') })
    expect(toSave(typed({ interest: '5', taxExempt: '-3' }))).toMatchObject({ ok: false, problem: expect.stringContaining('Box 8 ') })
    expect(form(typed({ interest: '$1,200.50' }))).toEqual({ kind: 'interest', payer: 'Bank', boxes: { interest: 1200.5, treasury: 0, federalWithheld: 0, taxExempt: 0 }, others: [] })
  })

  it('sends the form and nothing about the file it came from', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }))
    await save1099('tok', 2025, form(uploaded()))
    await listSaved1099s('tok')
    await deleteSaved1099('tok', 'a/b')
    const calls = fetchMock.mock.calls.map(([url, init]) => [String(url).replace(/^.*\/api\/v1/, ''), init!.method ?? 'GET'])
    expect(calls).toEqual([['/tax/1099s', 'POST'], ['/tax/1099s', 'GET'], ['/tax/1099s/a%2Fb', 'DELETE']])
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]!.body))
    expect(Object.keys(body).sort()).toEqual(['form', 'taxYear'])
    expect(Object.keys(body.form).sort()).toEqual(['boxes', 'kind', 'others', 'payer'])
    expect(String(fetchMock.mock.calls[0][1]!.body)).not.toContain('a.pdf')
  })
})
