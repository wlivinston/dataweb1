import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle, FileUp, Info, Lock, Plus, Save, ShieldCheck, Trash2 } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { estimateFederalTax, type TaxInput, type W2 } from '@/lib/tax/federalEstimate'
import { FEDERAL_YEARS, type FilingStatus } from '@/lib/tax/federalTables'
import { parseMoney } from '@/lib/money'
import { useAuth } from '@/hooks/useAuth'
import Form1040Panel from '@/components/Form1040Panel'
import EarnedIncomeQuestions from '@/components/EarnedIncomeQuestions'
import InvestmentIncome from '@/components/InvestmentIncome'
import { hasBlockingBox, notChecked, statementsFrom, unreadable1099Boxes, type Form1099Draft } from '@/lib/tax/investmentDrafts'
import StockSales from '@/components/StockSales'
import { capitalFrom, emptyStockSales, unreadableSales } from '@/lib/tax/stockSalesDrafts'
import TipsOvertime from '@/components/TipsOvertime'
import { shownOnW2 } from '@/lib/tax/tipsOvertime'
import { PAY_NAMES, type W2PayKey } from '@/lib/tax/w2Parse'
import { answersOf, applySavedPay, emptyTipsOvertimeDraft, fillPay, payOf, payToSave, stillUnread, unusablePay, type TipsOvertimeDraft } from '@/lib/tax/tipsOvertimeDrafts'
import { emptyEicAnswers } from '@/lib/tax/earnedIncomeCredit'
import { deleteSavedW2, listSavedW2s, needsTwoFactor, saveW2, TaxDocumentsError, type SavedW2, type SavedW2Values } from '@/lib/taxDocuments'

/** What was read from a file into one W-2 card, until the user confirms it. */
interface PdfFill {
  file: string
  source: 'PDF' | 'picture'
  /** Boxes that could not be read: they must be typed, since an empty box counts as $0. */
  unread: BoxKey[]
  /** The piece of the picture each box was read from. */
  snippets: Partial<Record<BoxKey, string>>
  /** Tips, overtime and employer number read into the "Tips and overtime" card, as they stood in the file. */
  pay: Array<{ key: W2PayKey | 'ein'; name: string; value: string; snippet?: string }>
  /** Of those, the ones seen but not read. */
  payUnread: W2PayKey[]
  /** Boxes filled from the PDF that the user has not edited since. */
  fromPdf: BoxKey[]
  conflicts: BoxKey[]
  notes: string[]
  confirmed: boolean
}

const formatBox = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const STATUSES: Array<{ value: FilingStatus; label: string }> = [
  { value: 'single', label: 'Single' },
  { value: 'married_joint', label: 'Married filing jointly' },
  { value: 'married_separate', label: 'Married filing separately' },
  { value: 'head_of_household', label: 'Head of household' },
  { value: 'surviving_spouse', label: 'Qualifying surviving spouse' },
]

const BOXES: Array<{ key: BoxKey; box: string; label: string }> = [
  { key: 'wages', box: '1', label: 'Wages, tips, other compensation' },
  { key: 'federalWithheld', box: '2', label: 'Federal income tax withheld' },
  { key: 'socialSecurityWages', box: '3', label: 'Social Security wages' },
  { key: 'socialSecurityWithheld', box: '4', label: 'Social Security tax withheld' },
  { key: 'medicareWages', box: '5', label: 'Medicare wages and tips' },
  { key: 'medicareWithheld', box: '6', label: 'Medicare tax withheld' },
]

type BoxKey = 'wages' | 'federalWithheld' | 'socialSecurityWages' | 'socialSecurityWithheld' | 'medicareWages' | 'medicareWithheld'
type W2Draft = { id: number; owner: 'taxpayer' | 'spouse'; employer: string } & Record<BoxKey, string>

const emptyW2 = (id: number, owner: 'taxpayer' | 'spouse' = 'taxpayer'): W2Draft =>
  ({ id, owner, employer: '', wages: '', federalWithheld: '', socialSecurityWages: '', socialSecurityWithheld: '', medicareWages: '', medicareWithheld: '' })

const money = (amount: number) =>
  `${amount < 0 ? '-' : ''}$${Math.abs(amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const years = Object.keys(FEDERAL_YEARS).map(Number).sort((a, b) => b - a)

/**
 * A federal income tax estimate from W-2s. Everything is worked out in the
 * browser; nothing typed here is sent anywhere.
 */
const TaxEstimator: React.FC = () => {
  // The latest supported year: the one people are planning for.
  const [year, setYear] = useState(years[0])
  const [status, setStatus] = useState<FilingStatus>('single')
  const [you, setYou] = useState({ age65OrOlder: false, blind: false })
  const [spouse, setSpouse] = useState({ age65OrOlder: false, blind: false })
  const [children, setChildren] = useState('0')
  const [others, setOthers] = useState('0')
  const [dependent, setDependent] = useState(false)
  const [eic, setEic] = useState(emptyEicAnswers)
  const [drafts, setDrafts] = useState<W2Draft[]>([emptyW2(1)])
  const [nextId, setNextId] = useState(2)
  const [forms1099, setForms1099] = useState<Form1099Draft[]>([])
  const [stockSales, setStockSales] = useState(emptyStockSales)
  const [tipsOvertime, setTipsOvertime] = useState(emptyTipsOvertimeDraft)
  const [pdfFills, setPdfFills] = useState<Record<number, PdfFill>>({})
  const [uploadMessage, setUploadMessage] = useState<{ tone: 'error' | 'info'; text: string } | null>(null)
  const [reading, setReading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const joint = status === 'married_joint'

  // --- Saved W-2s (encrypted on the server; two-factor sign-in required) ---
  const { user, session, assurance } = useAuth()
  const token = user && assurance.satisfied ? session?.access_token ?? null : null
  const [saved, setSaved] = useState<SavedW2[] | null>(null)
  const [savedState, setSavedState] = useState<'idle' | 'loading' | 'needs-2fa' | 'error'>('idle')
  const [savedMessage, setSavedMessage] = useState<{ text: string; error: boolean } | null>(null)
  /** Which saved document each W-2 card holds, and whether it changed since. */
  const [savedAs, setSavedAs] = useState<Record<number, { id: string; changed: boolean }>>({})
  const [savingId, setSavingId] = useState<number | null>(null)

  const refreshSaved = useCallback(async () => {
    if (!token) return
    setSavedState('loading')
    try {
      setSaved(await listSavedW2s(token))
      setSavedState('idle')
    } catch (error) {
      setSaved(null)
      setSavedState(needsTwoFactor(error) ? 'needs-2fa' : 'error')
      setSavedMessage({ text: error instanceof Error ? error.message : 'Your saved W-2s could not be loaded.', error: true })
    }
  }, [token])

  useEffect(() => { void refreshSaved() }, [refreshSaved])

  const unreadable = useMemo(() => {
    const bad: string[] = []
    drafts.forEach((draft, index) => {
      for (const { key, box } of BOXES) {
        const raw = draft[key]
        if (raw.trim() !== '' && parseMoney(raw) === null) bad.push(`W-2 #${index + 1} box ${box}`)
      }
    })
    return [...bad, ...unreadable1099Boxes(forms1099), ...unreadableSales(stockSales), ...unusablePay(tipsOvertime, drafts.map(d => d.id), year)]
  }, [drafts, forms1099, stockSales, tipsOvertime, year])

  const input = useMemo<TaxInput>(() => {
    const w2s: W2[] = drafts
      .filter(draft => joint || draft.owner === 'taxpayer')
      .map(draft => {
        const read = (key: BoxKey) => parseMoney(draft[key]) ?? 0
        return {
          owner: draft.owner,
          employer: draft.employer.trim() || undefined,
          wages: read('wages'),
          federalWithheld: read('federalWithheld'),
          socialSecurityWages: read('socialSecurityWages'),
          socialSecurityWithheld: read('socialSecurityWithheld'),
          medicareWages: read('medicareWages'),
          medicareWithheld: read('medicareWithheld'),
          ...payOf(tipsOvertime, draft.id, year),
        }
      })
      .filter(w => w.wages > 0 || w.federalWithheld > 0)
    return {
      year,
      filingStatus: status,
      taxpayer: you,
      spouse: joint ? spouse : undefined,
      qualifyingChildren: Number.parseInt(children, 10) || 0,
      otherDependents: Number.parseInt(others, 10) || 0,
      canBeClaimedAsDependent: dependent,
      w2s,
      ...statementsFrom(forms1099),
      capital: capitalFrom(stockSales),
      eic,
      tipsOvertime: answersOf(tipsOvertime),
    }
  }, [eic, tipsOvertime, drafts, forms1099, stockSales, joint, year, status, you, spouse, children, others, dependent])

  const estimate = useMemo(() => estimateFederalTax(input), [input])

  const update = (id: number, key: BoxKey | 'employer' | 'owner', value: string) => {
    setDrafts(list => list.map(draft => (draft.id === id ? { ...draft, [key]: value } : draft)))
    setSavedAs(map => (map[id] && !map[id].changed ? { ...map, [id]: { ...map[id], changed: true } } : map))
    // A box the user typed over is theirs, not the PDF's.
    setPdfFills(fills => {
      const fill = fills[id]
      if (!fill || !fill.fromPdf.includes(key as BoxKey)) return fills
      return { ...fills, [id]: { ...fill, fromPdf: fill.fromPdf.filter(k => k !== key), conflicts: fill.conflicts.filter(k => k !== key) } }
    })
  }

  const unread = (draft: W2Draft) => BOXES.filter(({ key }) => pdfFills[draft.id]?.unread.includes(key) && draft[key].trim() === '')
  // Only what the tips and overtime card shows for this W-2 can be typed there.
  const payShown = (draft: W2Draft) => status !== 'married_separate' && (joint || draft.owner === 'taxpayer')
  const unreadPay = (draft: W2Draft) => !payShown(draft) ? [] : stillUnread(tipsOvertime, draft.id, pdfFills[draft.id]?.payUnread ?? [], year)
  // The employer number is used only on a form that lists tips or overtime.
  const payRead = (draft: W2Draft) => (pdfFills[draft.id]?.pay ?? []).filter(p => p.key !== 'ein' || (shownOnW2(year) && (tipsOvertime.tips || tipsOvertime.overtime)))
  const toType = (draft: W2Draft) => [...unread(draft).map(b => `box ${b.box}`), ...unreadPay(draft).map(key => `${PAY_NAMES[key].replace(/^B/, 'b')} (under Tips and overtime)`)]
  const notConfirmed = (draft: W2Draft) => Boolean(pdfFills[draft.id]) && (!pdfFills[draft.id].confirmed || toType(draft).length > 0)
  const w2Unconfirmed = drafts.some(notConfirmed)
  const unconfirmed = w2Unconfirmed || forms1099.some(d => notChecked(d, year))

  const valuesOf = (draft: W2Draft): SavedW2Values | null => {
    const values: Partial<SavedW2Values> = { employer: draft.employer.trim() || null, owner: draft.owner }
    for (const { key } of BOXES) {
      const raw = draft[key].trim()
      const amount = raw === '' ? 0 : parseMoney(raw)
      if (amount === null || amount < 0) return null
      values[key] = amount
    }
    return values as SavedW2Values
  }

  const saveDraft = async (draft: W2Draft) => {
    if (!token) return
    const values = valuesOf(draft)
    if (!values) {
      setSavedMessage({ text: 'Fix the boxes that could not be read as amounts before saving.', error: true })
      return
    }
    const extra = payToSave(tipsOvertime, draft.id, year)
    if (extra.ok === false) {
      setSavedMessage({ text: extra.problem, error: true })
      return
    }
    setSavingId(draft.id)
    setSavedMessage(null)
    try {
      const doc = await saveW2(token, year, { ...values, ...extra.pay })
      // Saving changes replaces the earlier copy rather than keeping both.
      const previous = savedAs[draft.id]
      let kept = false
      if (previous) await deleteSavedW2(token, previous.id).catch(error => { kept = !(error instanceof TaxDocumentsError && error.status === 404) })
      setSavedAs(map => ({ ...map, [draft.id]: { id: doc.id, changed: false } }))
      setSavedMessage(kept
        ? { text: `Saved ${values.employer ?? 'the W-2'} for ${year}, but the earlier copy could not be deleted. Delete it from the list so it is not used by mistake.`, error: true }
        : { text: `Saved ${values.employer ?? 'the W-2'} for ${year}, encrypted.`, error: false })
      await refreshSaved()
    } catch (error) {
      if (needsTwoFactor(error)) setSavedState('needs-2fa')
      setSavedMessage({ text: error instanceof Error ? error.message : 'The W-2 could not be saved.', error: true })
    } finally {
      setSavingId(null)
    }
  }

  /** An edit in the tips and overtime card also changes the W-2 it belongs to. */
  const changeTipsOvertime = (next: TipsOvertimeDraft) => {
    setSavedAs(map => Object.fromEntries(Object.entries(map).map(([id, doc]) =>
      [id, next.pay[Number(id)] !== tipsOvertime.pay[Number(id)] ? { ...doc, changed: true } : doc])))
    setTipsOvertime(next)
  }

  const applySaved = (doc: SavedW2) => {
    const id = nextId
    const draft: W2Draft = { ...emptyW2(id, doc.w2.owner), employer: doc.w2.employer ?? '' }
    for (const { key } of BOXES) draft[key] = doc.w2[key] ? formatBox(doc.w2[key]) : ''
    // Replace the empty starting card instead of adding beside it.
    const blank = drafts.find(d => !d.employer && BOXES.every(({ key }) => d[key].trim() === '') && !pdfFills[d.id] && !savedAs[d.id])
    setDrafts(list => (blank ? list.map(d => (d.id === blank.id ? { ...draft, id: blank.id } : d)) : [...list, draft]))
    setTipsOvertime(current => applySavedPay(current, blank ? blank.id : id, doc.w2))
    setSavedAs(map => ({ ...map, [blank ? blank.id : id]: { id: doc.id, changed: false } }))
    if (!blank) setNextId(n => n + 1)
    if (doc.taxYear !== year && years.includes(doc.taxYear)) setYear(doc.taxYear)
  }

  const removeSaved = async (doc: SavedW2) => {
    if (!token) return
    if (!window.confirm(`Delete the saved W-2${doc.w2.employer ? ` from ${doc.w2.employer}` : ''} (${doc.taxYear})? This cannot be undone.`)) return
    try {
      await deleteSavedW2(token, doc.id)
      setSavedAs(map => Object.fromEntries(Object.entries(map).filter(([, v]) => v.id !== doc.id)))
      setSavedMessage({ text: 'Deleted.', error: false })
      await refreshSaved()
    } catch (error) {
      setSavedMessage({ text: error instanceof Error ? error.message : 'The W-2 could not be deleted.', error: true })
    }
  }

  const onPdf = async (file: File) => {
    setReading(true)
    setUploadMessage(null)
    try {
      // Loaded only when a W-2 is uploaded; runs in this browser.
      const { readW2File } = await import('@/lib/tax/w2Pdf')
      const { read: result, from } = await readW2File(file)
      const source = from === 'picture' ? 'picture' as const : 'PDF' as const
      const snippets: Partial<Record<BoxKey | W2PayKey | 'ein', string>> = {}
      if (result.ok && result.snippets) {
        const { pictureUrl } = await import('@/lib/tax/w2Ocr')
        for (const [key, picture] of Object.entries(result.snippets)) snippets[key as keyof typeof snippets] = pictureUrl(picture)
      }
      if (!result.ok) {
        setUploadMessage({ tone: 'error', text: `${file.name}: ${result.reason}` })
        return
      }
      const filled = (Object.keys(result.boxes) as BoxKey[])
      if (filled.length === 0) {
        setUploadMessage({ tone: 'error', text: `${file.name}: no W-2 boxes could be read. Type them in by hand.` })
        return
      }
      const blank = drafts.find(d => !d.employer && BOXES.every(({ key }) => d[key].trim() === '') && !pdfFills[d.id])
      const id = blank ? blank.id : nextId
      const draft: W2Draft = { ...(blank ?? emptyW2(id)), employer: result.employer ?? (blank?.employer || '') }
      for (const key of filled) draft[key] = formatBox(result.boxes[key]!.value)
      setDrafts(list => (blank ? list.map(d => (d.id === id ? draft : d)) : [...list, draft]))
      if (!blank) setNextId(n => n + 1)
      setTipsOvertime(current => fillPay(current, id, result))
      const notes = [...result.notes]
      if (result.year !== null) {
        if (years.includes(result.year)) {
          if (result.year !== year) {
            setYear(result.year)
            notes.unshift(`Tax year set to ${result.year}, as printed on this W-2.`)
          }
        } else {
          notes.unshift(`This W-2 is for ${result.year}, which this estimate does not support yet.`)
        }
      } else {
        notes.unshift(`The year on this W-2 could not be read. Check that the tax year above (${year}) is the one printed on it.`)
      }
      setPdfFills(fills => ({
        ...fills,
        [id]: {
          file: file.name,
          source,
          unread: BOXES.map(b => b.key).filter(key => !result.boxes[key]),
          snippets,
          pay: [
            ...(Object.keys(result.pay) as W2PayKey[]).map(key => ({ key, name: PAY_NAMES[key], value: formatBox(result.pay[key]!.value), snippet: snippets[key] })),
            ...(result.ein ? [{ key: 'ein' as const, name: 'Box b, employer number', value: result.ein, snippet: snippets.ein }] : []),
          ],
          payUnread: result.payUnread,
          fromPdf: filled,
          conflicts: filled.filter(key => result.boxes[key]!.confidence === 'conflict'),
          notes,
          confirmed: false,
        },
      }))
      setUploadMessage({ tone: 'info', text: `Read ${filled.length} of 6 boxes from ${file.name}. Check each one against your W-2 below.` })
    } finally {
      setReading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-gray-900">Federal tax estimate</h1>
        <p className="mt-1 text-gray-600">
          Enter the numbers from your W-2s, and any interest, dividends and stock sales, to estimate your federal income tax refund or balance due.
        </p>
        <p className="mt-2 flex items-center gap-2 text-sm text-gray-500">
          <Lock className="h-4 w-4" aria-hidden="true" />
          Worked out in your browser. Nothing you type here is sent or saved unless you choose &quot;Save to my account&quot;.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-lg">About you</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="tax-year">Tax year</Label>
                  <select id="tax-year" className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm" value={year} onChange={e => setYear(Number(e.target.value))}>
                    {years.map(y => <option key={y} value={y}>{y}</option>)}
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="tax-status">Filing status</Label>
                  <select id="tax-status" className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm" value={status} onChange={e => setStatus(e.target.value as FilingStatus)}>
                    {STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </div>
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">You</legend>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={you.age65OrOlder} onChange={e => setYou({ ...you, age65OrOlder: e.target.checked })} /> 65 or older by the end of the year</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={you.blind} onChange={e => setYou({ ...you, blind: e.target.checked })} /> Blind</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={dependent} onChange={e => setDependent(e.target.checked)} /> Someone else can claim me as a dependent</label>
              </fieldset>
              {joint && (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">Your spouse</legend>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={spouse.age65OrOlder} onChange={e => setSpouse({ ...spouse, age65OrOlder: e.target.checked })} /> 65 or older by the end of the year</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={spouse.blind} onChange={e => setSpouse({ ...spouse, blind: e.target.checked })} /> Blind</label>
                </fieldset>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="tax-children">Children under 17</Label>
                  <Input id="tax-children" inputMode="numeric" value={children} onChange={e => setChildren(e.target.value.replace(/\D/g, ''))} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="tax-others">Other dependents</Label>
                  <Input id="tax-others" inputMode="numeric" value={others} onChange={e => setOthers(e.target.value.replace(/\D/g, ''))} />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card data-testid="saved-w2s">
            <CardHeader className="pb-2">
              <CardTitle className="text-lg flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-green-600" aria-hidden="true" /> Your saved W-2s</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {!user ? (
                <p className="text-gray-600">Sign in to keep your W-2s in your account. They are stored encrypted and need two-factor sign-in to open.</p>
              ) : !token ? (
                <p className="text-gray-600">Finish signing in to see your saved W-2s.</p>
              ) : savedState === 'needs-2fa' ? (
                <p className="text-amber-800" role="status">
                  Saving tax documents needs two-factor sign-in. Turn it on with the shield button in the top bar, then come back here.
                </p>
              ) : savedState === 'loading' && saved === null ? (
                <p className="text-gray-500">Loading…</p>
              ) : savedState === 'error' ? (
                <p className="text-red-700" role="alert">{savedMessage?.text}</p>
              ) : saved && saved.length > 0 ? (
                <ul className="divide-y">
                  {saved.map(doc => (
                    <li key={doc.id} className="flex items-center justify-between gap-2 py-1.5">
                      <span>
                        <strong>{doc.taxYear}</strong> · {doc.w2.employer || 'W-2'} · wages {formatBox(doc.w2.wages)}
                        {doc.w2.owner === 'spouse' ? ' (spouse)' : ''}
                      </span>
                      <span className="flex gap-1 shrink-0">
                        {drafts.some(d => savedAs[d.id]?.id === doc.id)
                          ? <Button type="button" size="sm" variant="outline" disabled>In use</Button>
                          : <Button type="button" size="sm" variant="outline" onClick={() => applySaved(doc)}>Use</Button>}
                        <Button type="button" size="sm" variant="ghost" onClick={() => void removeSaved(doc)} aria-label={`Delete saved W-2 ${doc.w2.employer || ''} ${doc.taxYear}`}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-gray-600">None saved yet. Use &quot;Save to my account&quot; on a W-2 below.</p>
              )}
              {savedMessage && savedState === 'idle' && (
                <p className={savedMessage.error ? 'text-red-700' : 'text-green-800'} role={savedMessage.error ? 'alert' : 'status'}>{savedMessage.text}</p>
              )}
            </CardContent>
          </Card>

          <Card className="border-dashed">
            <CardContent className="pt-5 space-y-2">
              <input
                ref={fileInput}
                type="file"
                accept="application/pdf,.pdf,image/jpeg,image/png,image/webp"
                className="hidden"
                id="w2-pdf-upload"
                onChange={e => { const file = e.target.files?.[0]; if (file) void onPdf(file) }}
              />
              <Button type="button" variant="outline" onClick={() => fileInput.current?.click()} disabled={reading}>
                <FileUp className="h-4 w-4 mr-2" /> {reading ? 'Reading…' : 'Upload a W-2 (PDF, scan or photo)'}
              </Button>
              <p className="text-xs text-gray-500">
                It is read here in your browser and not uploaded anywhere, and your Social Security number is not used. A PDF from your payroll provider reads best. For a photo, lay the page flat in good light and fill the picture with it.
              </p>
              {reading && <p role="status" className="text-sm text-gray-600">A photo or scan can take up to a minute on a phone.</p>}
              {uploadMessage && (
                <p role={uploadMessage.tone === 'error' ? 'alert' : 'status'} className={`text-sm ${uploadMessage.tone === 'error' ? 'text-red-700' : 'text-green-800'}`}>
                  {uploadMessage.text}
                </p>
              )}
            </CardContent>
          </Card>

          {drafts.map((draft, index) => (
            <Card key={draft.id} data-testid="w2-card">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-lg">W-2 #{index + 1}</CardTitle>
                  {drafts.length > 1 && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => { setDrafts(list => list.filter(d => d.id !== draft.id)); setPdfFills(fills => { const next = { ...fills }; delete next[draft.id]; return next }) }} aria-label={`Remove W-2 #${index + 1}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {pdfFills[draft.id] && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2" data-testid="w2-pdf-fill">
                    <p>Read from <strong>{pdfFills[draft.id].file}</strong>. Boxes marked &quot;from {pdfFills[draft.id].source}&quot; must be checked against your W-2.</p>
                    {pdfFills[draft.id].notes.length > 0 && (
                      <ul className="list-disc pl-5 space-y-0.5">{pdfFills[draft.id].notes.map(n => <li key={n}>{n}</li>)}</ul>
                    )}
                    {payRead(draft).length > 0 && (
                      <div data-testid="w2-pay-read">
                        <p>Also read from this W-2, to check too. You can change them under Tips and overtime below.</p>
                        <ul className="mt-1 space-y-1">
                          {payRead(draft).map(p => (
                            <li key={p.name}>
                              {p.name}: <strong>{p.value}</strong>
                              {p.snippet && <img src={p.snippet} alt={`${p.name} in your picture`} className="mt-1 max-h-14 max-w-full rounded border border-gray-200 bg-white object-contain" />}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <label className="flex items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={!notConfirmed(draft)}
                        disabled={toType(draft).length > 0}
                        onChange={e => setPdfFills(fills => ({ ...fills, [draft.id]: { ...fills[draft.id], confirmed: e.target.checked } }))}
                      />
                      I have checked these boxes against my W-2
                    </label>
                    {toType(draft).length > 0 && <p>First fill in {toType(draft).join(', ')}. Enter 0 if it is empty on your W-2.</p>}
                  </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor={`w2-${draft.id}-employer`}>Employer (optional)</Label>
                    <Input id={`w2-${draft.id}-employer`} value={draft.employer} onChange={e => update(draft.id, 'employer', e.target.value)} />
                  </div>
                  {joint && (
                    <div className="space-y-1">
                      <Label htmlFor={`w2-${draft.id}-owner`}>Whose W-2</Label>
                      <select id={`w2-${draft.id}-owner`} className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm" value={draft.owner} onChange={e => update(draft.id, 'owner', e.target.value)}>
                        <option value="taxpayer">Mine</option>
                        <option value="spouse">My spouse&apos;s</option>
                      </select>
                    </div>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {BOXES.map(({ key, box, label }) => (
                    <div key={key} className="space-y-1">
                      <Label htmlFor={`w2-${draft.id}-${key}`} className="text-xs">
                        Box {box}: {label}
                        {pdfFills[draft.id]?.fromPdf.includes(key) && (
                          <span className={`ml-1 rounded px-1 ${pdfFills[draft.id].conflicts.includes(key) ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-900'}`}>
                            {pdfFills[draft.id].conflicts.includes(key) ? (pdfFills[draft.id].source === 'PDF' ? 'copies disagree' : 'check this') : `from ${pdfFills[draft.id].source}`}
                          </span>
                        )}
                      </Label>
                      <Input
                        id={`w2-${draft.id}-${key}`}
                        inputMode="decimal"
                        placeholder="0.00"
                        value={draft[key]}
                        onChange={e => update(draft.id, key, e.target.value)}
                        className={pdfFills[draft.id]?.fromPdf.includes(key) ? (pdfFills[draft.id].conflicts.includes(key) ? 'border-red-400' : 'border-amber-400') : unread(draft).some(b => b.key === key) ? 'border-red-400' : undefined}
                      />
                      {pdfFills[draft.id]?.snippets[key] && (
                        <img src={pdfFills[draft.id].snippets[key]} alt={`Box ${box} in your picture`} className="max-h-14 max-w-full rounded border border-gray-200 bg-white object-contain" />
                      )}
                    </div>
                  ))}
                </div>
                {token && savedState !== 'needs-2fa' && (
                  <div className="flex items-center gap-2 pt-1">
                    {savedAs[draft.id] && !savedAs[draft.id].changed ? (
                      <span className="flex items-center gap-1 text-sm text-green-700"><CheckCircle className="h-4 w-4" aria-hidden="true" /> Saved to your account</span>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void saveDraft(draft)}
                        disabled={savingId === draft.id || notConfirmed(draft) || BOXES.every(({ key }) => draft[key].trim() === '')}
                        title={notConfirmed(draft) ? 'Tick that you checked the boxes first' : undefined}
                      >
                        <Save className="h-4 w-4 mr-1" />
                        {savingId === draft.id ? 'Saving…' : savedAs[draft.id] ? 'Save changes' : 'Save to my account'}
                      </Button>
                    )}
                  </div>
                )}
                {!joint && draft.owner === 'spouse' && (
                  <p className="text-xs text-amber-700">This is marked as your spouse&apos;s W-2; it is only used on a joint return.</p>
                )}
              </CardContent>
            </Card>
          ))}
          <Button type="button" variant="outline" onClick={() => { setDrafts(list => [...list, emptyW2(nextId)]); setNextId(id => id + 1) }}>
            <Plus className="h-4 w-4 mr-2" /> Add another W-2
          </Button>

          <TipsOvertime
            year={year}
            status={status}
            w2s={drafts.map((d, i) => ({ id: d.id, owner: d.owner, name: `W-2 #${i + 1}${d.employer.trim() ? ` (${d.employer.trim()})` : ''}` })).filter(d => joint || d.owner === 'taxpayer')}
            draft={tipsOvertime}
            onChange={changeTipsOvertime}
            amounts={{ tips: estimate.ok ? estimate.detail.tips?.deduction ?? 0 : 0, overtime: estimate.ok ? estimate.detail.overtime?.deduction ?? 0 : 0 }}
          />

          <InvestmentIncome
            year={year}
            drafts={forms1099}
            onChange={setForms1099}
            token={token}
            onYear={formYear => {
              const nothingEntered = forms1099.length === 0 && stockSales.sales.length === 0 && drafts.every(d => BOXES.every(({ key }) => d[key].trim() === ''))
              if (nothingEntered && years.includes(formYear)) setYear(formYear)
              return nothingEntered && years.includes(formYear)
            }}
          />

          <StockSales year={year} draft={stockSales} onChange={setStockSales} />

          {estimate.ok && estimate.detail.mayQualifyForEic && status !== 'married_separate' && (
            <EarnedIncomeQuestions
              year={year}
              status={status}
              dependents={input.qualifyingChildren + input.otherDependents}
              answers={eic}
              onChange={setEic}
              amount={estimate.detail.eic}
            />
          )}
        </div>

        <div className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          {unreadable.length > 0 && (
            <Card className="border-red-200 bg-red-50">
              <CardContent className="pt-4 text-sm text-red-800">
                These boxes could not be read as amounts and are counted as zero: {unreadable.join(', ')}.
              </CardContent>
            </Card>
          )}
          {unconfirmed ? (
            <Card className="border-amber-200 bg-amber-50" data-testid="tax-unconfirmed">
              <CardContent className="pt-4 flex gap-2 text-sm text-amber-900">
                <Info className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                {w2Unconfirmed
                  ? <>Check the boxes read from your W-2 and tick &quot;I have checked these boxes against my W-2&quot; to see the estimate.</>
                  : forms1099.every(d => !notChecked(d, year) || d.fill?.source === 'account')
                  ? <>A 1099 from your account was saved for another tax year. Change the tax year, or see its card under Interest and dividends.</>
                  : <>Check the boxes read from your 1099 under Interest and dividends, and tick that you have, to see the estimate.</>}
              </CardContent>
            </Card>
          ) : !estimate.ok ? (
            <Card className="border-amber-200 bg-amber-50" data-testid="tax-refusal">
              <CardContent className="pt-4 flex gap-2 text-sm text-amber-900">
                <Info className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" /> {estimate.refusal}
              </CardContent>
            </Card>
          ) : (
            <>
              <Card className={estimate.refundOrOwed >= 0 ? 'border-green-300' : 'border-red-300'} data-testid="tax-result">
                <CardContent className="pt-5">
                  <p className="text-sm text-gray-600">{estimate.refundOrOwed >= 0 ? 'Estimated refund' : 'Estimated amount you owe'} ({estimate.year})</p>
                  <p className={`text-3xl font-bold ${estimate.refundOrOwed >= 0 ? 'text-green-700' : 'text-red-700'}`}>{money(Math.abs(estimate.refundOrOwed))}</p>
                  <p className="mt-1 text-xs text-gray-500">An estimate, not a tax return. See what is not included below.</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">How it was worked out</CardTitle></CardHeader>
                <CardContent>
                  <table className="w-full text-sm">
                    <tbody>
                      {estimate.lines.map(l => (
                        <tr key={l.form + l.label} className={`border-t align-top ${l.kind === 'subtotal' || l.kind === 'result' ? 'font-semibold' : ''}`}>
                          <td className="py-1.5 pr-2">
                            {l.label}
                            <span className="block text-xs font-normal text-gray-500">{l.form}{l.how ? ` - ${l.how}` : ''}</span>
                          </td>
                          <td className="py-1.5 text-right font-mono whitespace-nowrap">{money(l.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
              {estimate.notes.length > 0 && (
                <Card className="border-amber-200">
                  <CardHeader className="pb-2"><CardTitle className="text-base flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden="true" /> Worth a look</CardTitle></CardHeader>
                  <CardContent><ul className="list-disc pl-5 space-y-1 text-sm text-gray-700">{estimate.notes.map(n => <li key={n}>{n}</li>)}</ul></CardContent>
                </Card>
              )}
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Not included in this estimate</CardTitle></CardHeader>
                <CardContent className="space-y-3">
                  <ul className="list-disc pl-5 space-y-1 text-sm text-gray-700">{estimate.notIncluded.map(n => <li key={n}>{n}</li>)}</ul>
                  <p className="text-xs text-gray-500">If any of these apply to you, your actual tax will differ. Figures from: {estimate.sources.join('; ')}.</p>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>

      {!unconfirmed && unreadable.length === 0 && estimate.ok && <Form1040Panel input={input} blockingBox={hasBlockingBox(forms1099)} />}
    </div>
  )
}

export default TaxEstimator
