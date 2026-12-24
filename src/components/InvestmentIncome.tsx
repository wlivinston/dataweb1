import React, { useRef, useState } from 'react'
import { CheckCircle, FileUp, Plus, Save, Trash2 } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useSaved1099s } from '@/hooks/useSaved1099s'
import type { Saved1099 } from '@/lib/taxDocuments'
import { boxesToType, contentOf, draftFrom, draftFromSaved, FORM_1099, notChecked, otherBoxNotes, sameForm, savedNow, toSave, type Form1099Draft, type Form1099Kind } from '@/lib/tax/investmentDrafts'

interface Props {
  year: number
  drafts: Form1099Draft[]
  onChange: (drafts: Form1099Draft[]) => void
  /** For the account's saved forms; null when not (fully) signed in. */
  token: string | null
  /** Sets the page to a saved form's tax year. False, changing nothing, once something is entered for the current one. */
  onYear: (year: number) => boolean
}

const nextIdIn = (drafts: Form1099Draft[]) => Math.max(0, ...drafts.map(d => d.id)) + 1
/** The amount that says most about a form, for the list of saved ones. */
const headline = ({ kind, boxes }: Saved1099['form']) => {
  const amounts = FORM_1099[kind].boxes
  const { key, label } = amounts.find(b => boxes[b.key]) ?? amounts[0]
  return `${label.toLowerCase().replace(/^u\.s\./, 'U.S.').replace('treasury', 'Treasury')} ${(boxes[key] ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** Interest and dividends, typed in or read from Forms 1099-INT and 1099-DIV. */
const InvestmentIncome: React.FC<Props> = ({ year, drafts, onChange, token, onYear }) => {
  const fileInput = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  // Reading takes a while; cards may be edited meanwhile.
  const latest = useRef(drafts)
  latest.current = drafts
  const account = useSaved1099s(token)
  const [savingId, setSavingId] = useState<number | null>(null)
  const [savedMessage, setSavedMessage] = useState<{ error: boolean; text: string } | null>(null)
  const add = (kind: Form1099Kind) => onChange([...drafts, { id: nextIdIn(drafts), kind, payer: '', boxes: {} }])
  const change = (id: number, update: (draft: Form1099Draft) => Form1099Draft) => onChange(latest.current.map(d => (d.id === id ? update(d) : d)))

  const setBox = (id: number, key: string, value: string) => change(id, d => ({
    ...d,
    boxes: { ...d.boxes, [key]: value },
    // A box typed over is the user's own, not the file's.
    ...(d.fill && { fill: { ...d.fill, read: d.fill.read.filter(k => k !== key) } }),
  }))

  const onFile = async (file: File) => {
    setReading(true)
    setMessage(null)
    try {
      // Loaded only when a form is uploaded; runs in this browser.
      const { read1099File } = await import('@/lib/tax/f1099File')
      const { read, from } = await read1099File(file)
      if (read.ok === false) {
        setMessage({ error: true, text: `${file.name}: ${read.reason}` })
        return
      }
      const source = from === 'picture' ? 'picture' as const : 'PDF' as const
      const pictureUrl = from === 'picture' ? (await import('@/lib/tax/w2Ocr')).pictureUrl : null
      const cards = [...latest.current]
      let added = 0
      for (const form of read.forms) {
        const snippets = pictureUrl ? Object.fromEntries(Object.entries(form.snippets ?? {}).map(([key, picture]) => [key, pictureUrl(picture)])) : {}
        const card = draftFrom(nextIdIn(cards), form, { file: file.name, source, year: read.year, notes: read.notes, snippets })
        if (cards.some(d => sameForm(d, card))) continue
        cards.push(card)
        added++
      }
      if (added > 0) onChange(cards)
      const same = read.forms.length - added
      setMessage(added > 0
        ? { error: false, text: `Read ${added === 1 ? `one form (${FORM_1099[cards[cards.length - 1].kind].form})` : `${added} forms`} from ${file.name}. Check ${added === 1 ? 'it' : 'each one'} below.${same > 0 ? ' Another was left out because it is already here.' : ''}` }
        : { error: true, text: `${file.name}: a form with the same payer and amounts is already here, so it was not added again. If you really have two such forms, type the second one in.` })
    } catch {
      setMessage({ error: true, text: `${file.name} could not be read. Type the boxes in by hand.` })
    } finally {
      setReading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const failed = (error: unknown, otherwise: string) => setSavedMessage({ error: true, text: error instanceof Error ? error.message : otherwise })

  const openSaved = (doc: Saved1099) => {
    const card = draftFromSaved(nextIdIn(drafts), doc)
    if (drafts.some(d => sameForm(d, card))) {
      setSavedMessage({ error: true, text: 'A form with the same payer and amounts is already below, so this one was not added: its income would count twice.' })
      return
    }
    onChange([...drafts, card])
    if (doc.taxYear === year) setSavedMessage(null)
    else if (onYear(doc.taxYear)) {
      setSavedMessage({ error: false, text: `Tax year set to ${doc.taxYear}, the year this form was saved for.` })
    } else setSavedMessage({ error: true, text: `That form was saved for ${doc.taxYear}, not ${year}. See its card below.` })
  }

  const removeSaved = async (doc: Saved1099) => {
    if (!window.confirm(`Delete the saved ${FORM_1099[doc.form.kind].form}${doc.form.payer ? ` from ${doc.form.payer}` : ''} (${doc.taxYear})? This cannot be undone.`)) return
    try {
      await account.remove(doc.id)
      onChange(latest.current.map(d => (d.saved?.id === doc.id ? { ...d, saved: undefined } : d)))
      setSavedMessage({ error: false, text: 'Deleted from your account.' })
    } catch (error) {
      failed(error, 'The form could not be deleted.')
    }
  }

  const saveCard = async (draft: Form1099Draft) => {
    const now = toSave(draft)
    if (now.ok === false) {
      setSavedMessage({ error: true, text: now.problem })
      return
    }
    const content = contentOf(now.form)
    const name = now.form.payer || `the ${FORM_1099[draft.kind].form}`
    const same = account.list?.find(doc => doc.taxYear === year && doc.id !== draft.saved?.id && contentOf(doc.form) === content)
    if (same) {
      if (!draft.saved) change(draft.id, d => ({ ...d, saved: { id: same.id, year, content } }))
      setSavedMessage({ error: Boolean(draft.saved), text: `The same form is already in your account for ${year}, so it was not saved again.` })
      return
    }
    setSavingId(draft.id)
    setSavedMessage(null)
    try {
      const { doc, kept } = await account.save(year, now.form, draft.saved?.id)
      change(draft.id, d => ({
        ...d,
        saved: { id: doc.id, year, content },
        ...(d.fill?.source === 'account' && { fill: { ...d.fill, year } }),
      }))
      setSavedMessage(kept
        ? { error: true, text: `Saved ${name} for ${year}, but the earlier copy could not be deleted. Delete it from the list so it is not used by mistake.` }
        : { error: false, text: `Saved ${name} for ${year}, encrypted.` })
    } catch (error) {
      failed(error, 'The form could not be saved.')
    } finally {
      setSavingId(null)
    }
  }

  return (
    <Card data-testid="investment-income">
      <CardHeader className="pb-3"><CardTitle className="text-lg">Interest and dividends</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-gray-600">
          Upload or type in each Form 1099-INT or 1099-DIV from your bank or broker. Interest counts as income even if no form came: enter it in box 1. Leave a box empty if it is empty on your form.
        </p>
        <div className="space-y-2 rounded-md border p-3 text-sm" data-testid="saved-1099s">
          <p className="font-medium">Your saved 1099s</p>
          {!token ? (
            <p className="text-gray-600">Sign in to keep your 1099s in your account. They are stored encrypted and need two-factor sign-in to open.</p>
          ) : account.state === 'loading' ? (
            <p className="text-gray-500">Loading…</p>
          ) : account.state === 'needs-2fa' ? (
            <p className="text-amber-800">Saving tax documents needs two-factor sign-in. Turn it on with the shield button in the top bar, then come back here.</p>
          ) : account.state === 'error' ? (
            <p role="alert" className="text-red-700">{account.problem}</p>
          ) : account.list && account.list.length > 0 ? (
            <ul className="divide-y">
              {account.list.map(doc => {
                const used = drafts.some(d => d.saved?.id === doc.id)
                return (
                  <li key={doc.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="min-w-0 break-words"><strong>{doc.taxYear}</strong> · {doc.form.payer || FORM_1099[doc.form.kind].form} · {headline(doc.form)}</span>
                    <span className="flex shrink-0 gap-1">
                      <Button type="button" size="sm" variant="outline" disabled={used} onClick={() => openSaved(doc)}>{used ? 'In use' : 'Use'}</Button>
                      <Button type="button" size="sm" variant="ghost" onClick={() => void removeSaved(doc)} aria-label={`Delete saved ${FORM_1099[doc.form.kind].form} ${doc.form.payer} ${doc.taxYear}`}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="text-gray-600">None saved yet. Use &quot;Save to my account&quot; on a form below.</p>
          )}
          {token && savedMessage && <p role={savedMessage.error ? 'alert' : 'status'} className={savedMessage.error ? 'text-red-700' : 'text-green-800'}>{savedMessage.text}</p>}
        </div>
        <div className="space-y-2 rounded-md border border-dashed p-3">
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf,image/jpeg,image/png,image/webp"
            className="hidden"
            id="f1099-upload"
            onChange={e => { const file = e.target.files?.[0]; if (file) void onFile(file) }}
          />
          <Button type="button" variant="outline" onClick={() => fileInput.current?.click()} disabled={reading}>
            <FileUp className="h-4 w-4 mr-2" /> {reading ? 'Reading…' : 'Upload a 1099 (PDF, scan or photo)'}
          </Button>
          <p className="text-xs text-gray-500">
            It is read here in your browser and the file is not uploaded anywhere. A PDF from your bank or broker reads best, and a statement with several forms is fine. A photo or scan works only for the IRS&apos;s own form layout.
          </p>
          {reading && <p role="status" className="text-sm text-gray-600">A photo or scan can take up to a minute on a phone.</p>}
          {message && <p role={message.error ? 'alert' : 'status'} className={`text-sm ${message.error ? 'text-red-700' : 'text-green-800'}`}>{message.text}</p>}
        </div>
        {drafts.map(draft => {
          const { form, title, boxes } = FORM_1099[draft.kind]
          const { fill } = draft
          const toType = boxesToType(draft)
          return (
            <fieldset key={draft.id} className="rounded-md border p-3 space-y-3" data-testid={`form-1099-${draft.kind}`}>
              <legend className="px-1 text-sm font-medium">{title} ({form})</legend>
              <div className="flex items-end gap-2">
                <div className="flex-1 space-y-1">
                  <Label htmlFor={`inv-${draft.id}-payer`} className="text-xs">Payer (bank or broker)</Label>
                  <Input id={`inv-${draft.id}-payer`} value={draft.payer} onChange={e => change(draft.id, d => ({ ...d, payer: e.target.value }))} />
                </div>
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${form} ${draft.payer}`} onClick={() => onChange(drafts.filter(d => d.id !== draft.id))}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {fill && (
                <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="f1099-fill">
                  {fill.source === 'account'
                    ? <p>From your account, saved for {fill.year}.</p>
                    : <p>Read from <strong className="break-all">{fill.file}</strong>. Check every box against your form, the empty ones too.</p>}
                  {fill.year !== null && fill.year !== year && (
                    <p className="font-medium text-red-800">This form is for {fill.year}, but the tax year above is {year}. Change the tax year, or remove this form.</p>
                  )}
                  {fill.notes.length > 0 && <ul className="list-disc space-y-0.5 pl-5">{fill.notes.map(n => <li key={n}>{n}</li>)}</ul>}
                  {otherBoxNotes(draft).map(n => <p key={n.text} className={n.warning ? 'font-medium text-red-800' : undefined}>{n.text}</p>)}
                  {(fill.source !== 'account' || fill.year !== year) && <label className="flex items-start gap-2 font-medium">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={!notChecked(draft, year)}
                      disabled={toType.length > 0}
                      onChange={e => { const confirmedFor = e.target.checked ? year : null; change(draft.id, d => ({ ...d, fill: { ...d.fill!, confirmedFor } })) }}
                    />
                    I have checked these boxes against my form, and it is for {year}
                  </label>}
                  {toType.length > 0 && <p>First fill in {toType.map(b => `box ${b.box}`).join(', ')}. Enter 0 if it is empty on your form.</p>}
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                {boxes.map(({ key, box, label }) => (
                  <div key={key} className="space-y-1">
                    <Label htmlFor={`inv-${draft.id}-${key}`} className="text-xs">
                      Box {box}: {label}
                      {fill?.read.includes(key) && <span className="ml-1 rounded bg-amber-100 px-1 text-amber-900">from {fill.source}</span>}
                    </Label>
                    <Input
                      id={`inv-${draft.id}-${key}`}
                      inputMode="decimal"
                      placeholder="0.00"
                      value={draft.boxes[key] ?? ''}
                      onChange={e => setBox(draft.id, key, e.target.value)}
                      className={fill?.read.includes(key) ? 'border-amber-400' : toType.some(b => b.key === key) ? 'border-red-400' : undefined}
                    />
                    {fill?.snippets[key] && <img src={fill.snippets[key]} alt={`Box ${box} in your picture`} className="max-h-20 max-w-full rounded border border-gray-200 bg-white object-contain" />}
                  </div>
                ))}
              </div>
              {token && account.state === 'ready' && (savedNow(draft, year) ? (
                <p className="flex items-center gap-1 text-sm text-green-700"><CheckCircle className="h-4 w-4" aria-hidden="true" /> Saved to your account for {year}</p>
              ) : (
                <div className="space-y-1">
                  <Button type="button" size="sm" variant="outline" onClick={() => void saveCard(draft)} disabled={savingId !== null || notChecked(draft, year)}>
                    <Save className="h-4 w-4 mr-1" />
                    {savingId === draft.id ? 'Saving…' : !draft.saved ? 'Save to my account' : draft.saved.year === year ? 'Save changes' : `Change the saved copy from ${draft.saved.year} to ${year}`}
                  </Button>
                  {notChecked(draft, year) && <p className="text-xs text-gray-500">Tick that you checked the boxes first.</p>}
                </div>
              ))}
            </fieldset>
          )
        })}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => add('interest')}><Plus className="h-4 w-4 mr-1" /> Add interest (1099-INT)</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => add('dividends')}><Plus className="h-4 w-4 mr-1" /> Add dividends (1099-DIV)</Button>
        </div>
        {drafts.length > 0 && (
          <p className="text-xs text-gray-500">
            Foreign tax paid, early withdrawal penalties, bond premium and section 199A dividends can lower your tax but are not counted here. If those boxes hold more than a few dollars, full tax software may save you money.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

export default InvestmentIncome
