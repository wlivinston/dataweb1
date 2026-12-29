import React, { useMemo, useState } from 'react'
import { AlertTriangle, Download, FileText, Lock } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { estimateFederalTax, type TaxInput } from '@/lib/tax/federalEstimate'
import { KIDDIE_TAX_LIMIT } from '@/lib/tax/investmentIncome'
import {
  buildReturn, emptyDependent, emptyFilingDetails, type DependentDetails, type FilingDetails, type PersonDetails,
} from '@/lib/tax/form1040'

interface FieldProps {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  secret?: boolean
  className?: string
}

const Field: React.FC<FieldProps> = ({ id, label, value, onChange, placeholder, secret, className }) => (
  <div className={`space-y-1 ${className ?? ''}`}>
    <Label htmlFor={id} className="text-xs">{label}</Label>
    <Input id={id} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} autoComplete={secret ? 'off' : undefined} inputMode={secret ? 'numeric' : undefined} />
  </div>
)

const YesNo: React.FC<{ name: string; value: string; onChange: (value: 'yes' | 'no') => void; legend: string }> = ({ name, value, onChange, legend }) => (
  <fieldset className="space-y-1">
    <legend className="text-sm">{legend}</legend>
    <div className="flex gap-4 text-sm">
      {(['yes', 'no'] as const).map(option => (
        <label key={option} className="flex items-center gap-1.5">
          <input type="radio" name={name} checked={value === option} onChange={() => onChange(option)} /> {option === 'yes' ? 'Yes' : 'No'}
        </label>
      ))}
    </div>
  </fieldset>
)

const Tick: React.FC<{ checked: boolean; onChange: (checked: boolean) => void; children: React.ReactNode }> = ({ checked, onChange, children }) => (
  <label className="flex items-start gap-2 text-sm">
    <input type="checkbox" className="mt-1" checked={checked} onChange={e => onChange(e.target.checked)} /> <span>{children}</span>
  </label>
)

/**
 * Fill in the official Form 1040 and its schedules, to print, sign and mail.
 *
 * The PDF is made in this browser. Names, Social Security numbers and bank
 * details live in this component's state only: never sent, never saved, and
 * gone when the page is left.
 */
/** `blockingBox`: a 1099 read from a file has an amount in a box that these forms do not cover. */
const Form1040Panel: React.FC<{ input: TaxInput; blockingBox?: boolean }> = ({ input, blockingBox = false }) => {
  const [open, setOpen] = useState(false)
  const [details, setDetails] = useState<FilingDetails>(emptyFilingDetails)
  const [entered, setEntered] = useState<DependentDetails[]>([])
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const joint = input.filingStatus === 'married_joint'
  const separate = input.filingStatus === 'married_separate'
  const mayNameChild = input.filingStatus === 'head_of_household' || input.filingStatus === 'surviving_spouse'

  // One row per dependent the estimate counts, children first.
  const dependents = useMemo(() => {
    const children = entered.filter(p => p.kind === 'child')
    const others = entered.filter(p => p.kind === 'other')
    return [
      ...Array.from({ length: Math.min(input.qualifyingChildren, 20) }, (_, i) => children[i] ?? emptyDependent('child')),
      ...Array.from({ length: Math.min(input.otherDependents, 20) }, (_, i) => others[i] ?? emptyDependent('other')),
    ]
  }, [entered, input.qualifyingChildren, input.otherDependents])

  const { claimsEic, qualified, investment, claimsPay } = useMemo(() => {
    const estimate = estimateFederalTax({ ...input, wholeDollars: true })
    const detail = estimate.ok ? estimate.detail : null
    return {
      claimsEic: { any: (detail?.eic ?? 0) > 0, withChildren: (detail?.eic ?? 0) > 0 && (detail?.eicChildren ?? 0) > 0 },
      qualified: (detail?.qualifiedDividends ?? 0) > 0,
      claimsPay: Boolean(detail?.tips || detail?.overtime),
      investment: detail?.investmentIncome ?? 0,
    }
  }, [input])
  const hasSales = (input.capital?.sales.length ?? 0) > 0
  const has1099s = (input.interest?.length ?? 0) + (input.dividends?.length ?? 0) > 0

  const result = useMemo(() => buildReturn(input, { ...details, dependents, ...(blockingBox && { otherBoxes: 'yes' as const }) }), [input, details, dependents, blockingBox])

  const set = <K extends keyof FilingDetails>(key: K, value: FilingDetails[K]) => { setDone(null); setDetails(d => ({ ...d, [key]: value })) }
  const setPerson = (who: 'you' | 'spouse', key: keyof PersonDetails, value: string) => set(who, { ...details[who], [key]: value })
  const setDependent = (index: number, change: Partial<DependentDetails>) => {
    setDone(null)
    setEntered(dependents.map((p, i) => (i === index ? { ...p, ...change } : p)))
  }
  const confirm = (key: keyof FilingDetails['confirmations'], value: boolean) => set('confirmations', { ...details.confirmations, [key]: value })
  const deposit = (change: Partial<FilingDetails['directDeposit']>) => set('directDeposit', { ...details.directDeposit, ...change })

  const download = async () => {
    setTried(true)
    setError(null)
    setDone(null)
    if (!result.ok) return
    setBusy(true)
    try {
      const { fillReturn, loadOfficialForm } = await import('@/lib/tax/formPdf')
      const bytes = await fillReturn(result, loadOfficialForm)
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `Form-1040-${result.year}.pdf`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setDone([...new Set(result.forms.map(f => f.title))].join(', '))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The form could not be made. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const person = (who: 'you' | 'spouse', title: string) => (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-4">
        <Field id={`f-${who}-first`} label="First name and middle initial" value={details[who].firstName} onChange={v => setPerson(who, 'firstName', v)} />
        <Field id={`f-${who}-last`} label="Last name" value={details[who].lastName} onChange={v => setPerson(who, 'lastName', v)} />
        <Field id={`f-${who}-ssn`} label="Social Security number" secret placeholder="123-45-6789" value={details[who].ssn} onChange={v => setPerson(who, 'ssn', v)} />
        {(who === 'you' || joint) && <Field id={`f-${who}-job`} label="Occupation" value={details[who].occupation} onChange={v => setPerson(who, 'occupation', v)} />}
      </div>
    </fieldset>
  )

  return (
    <Card data-testid="form-1040">
      <CardHeader className="pb-3">
        <CardTitle className="text-lg flex items-center gap-2"><FileText className="h-5 w-5 text-green-600" aria-hidden="true" /> Your Form 1040</CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-gray-700">
          Get the official IRS Form 1040 for {input.year}, with the schedules it needs, filled in from this estimate. You print it, check it, sign it and mail it. DataAfrik does not file it for you.
        </p>
        {!open ? (
          <Button type="button" variant="outline" onClick={() => setOpen(true)}>Fill in my Form 1040</Button>
        ) : (
          <>
            <p className="flex items-start gap-2 text-sm text-gray-600">
              <Lock className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
              What you type here stays in this browser. It is not sent or saved, and is gone when you leave the page.
            </p>
            {person('you', 'You')}
            {(joint || separate) && person('spouse', 'Your spouse')}

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Address</legend>
              <div className="grid gap-3 sm:grid-cols-6">
                <Field id="f-street" className="sm:col-span-4" label="Street address" value={details.street} onChange={v => set('street', v)} />
                <Field id="f-apt" label="Apt." value={details.apt} onChange={v => set('apt', v)} />
                <Field id="f-phone" label="Phone (optional)" value={details.phone} onChange={v => set('phone', v)} />
                <Field id="f-city" className="sm:col-span-4" label="City or town" value={details.city} onChange={v => set('city', v)} />
                <Field id="f-state" label="State" placeholder="MD" value={details.state} onChange={v => set('state', v)} />
                <Field id="f-zip" label="ZIP code" value={details.zip} onChange={v => set('zip', v)} />
              </div>
              <Tick checked={details.mainHomeInUs} onChange={v => set('mainHomeInUs', v)}>
                My main home{joint ? ', and my spouse\'s,' : ''} was in the U.S. for more than half of {input.year}
              </Tick>
            </fieldset>

            {dependents.length > 0 && (
              <fieldset className="space-y-3">
                <legend className="text-sm font-medium">Dependents</legend>
                {dependents.map((p, i) => (
                  <div key={i} className="rounded-md border p-3 space-y-2">
                    <p className="text-xs text-gray-500">{p.kind === 'child' ? 'Child under 17' : 'Other dependent'}</p>
                    <div className="grid gap-3 sm:grid-cols-4">
                      <Field id={`f-dep${i}-first`} label="First name" value={p.firstName} onChange={v => setDependent(i, { firstName: v })} />
                      <Field id={`f-dep${i}-last`} label="Last name" value={p.lastName} onChange={v => setDependent(i, { lastName: v })} />
                      <Field id={`f-dep${i}-ssn`} label="Social Security number" secret value={p.ssn} onChange={v => setDependent(i, { ssn: v })} />
                      <Field id={`f-dep${i}-rel`} label="Relationship" placeholder="Son, daughter, parent" value={p.relationship} onChange={v => setDependent(i, { relationship: v })} />
                    </div>
                    <Tick checked={p.livedWithYou} onChange={v => setDependent(i, { livedWithYou: v })}>Lived with me in the U.S. for more than half of {input.year}</Tick>
                    {claimsEic.withChildren && (
                      <div className="space-y-2 border-t pt-2">
                        <p className="text-xs text-gray-500">For the earned income credit (Schedule EIC)</p>
                        <div className="grid gap-3 sm:grid-cols-4">
                          <Field id={`f-dep${i}-born`} label="Year of birth" placeholder="2015" value={p.birthYear} onChange={v => setDependent(i, { birthYear: v.replace(/\D/g, '').slice(0, 4) })} />
                          {p.livedWithYou && <Field id={`f-dep${i}-months`} label="Months lived with you (7-12)" value={p.months} onChange={v => setDependent(i, { months: v.replace(/\D/g, '').slice(0, 2) })} />}
                        </div>
                        <Tick checked={p.student} onChange={v => setDependent(i, { student: v })}>Full-time student during any part of 5 months of {input.year}</Tick>
                        <Tick checked={p.disabled} onChange={v => setDependent(i, { disabled: v })}>Permanently and totally disabled</Tick>
                      </div>
                    )}
                  </div>
                ))}
              </fieldset>
            )}
            {mayNameChild && dependents.length === 0 && (
              <Field id="f-qualifying" label="Name of the qualifying child who is not your dependent" value={details.qualifyingPersonName} onChange={v => set('qualifyingPersonName', v)} />
            )}

            {input.filingStatus === 'head_of_household' && (
              <Tick checked={details.marriedLivingApart} onChange={v => set('marriedLivingApart', v)}>
                I am married, but lived apart from my spouse for the last 6 months of {input.year} (or we are legally separated and lived apart at the end of the year)
              </Tick>
            )}

            <div className="space-y-3">
              {claimsEic.any && (
                <YesNo name="eic-denied" value={details.eicDeniedBefore} onChange={v => set('eicDeniedBefore', v)}
                  legend="Has the IRS ever reduced or denied an earned income credit you claimed (other than for a math or clerical error)?" />
              )}
              <YesNo name="digital" value={details.digitalAssets} onChange={v => set('digitalAssets', v)}
                legend={`At any time during ${input.year}, did you receive, sell, exchange or otherwise dispose of a digital asset (such as cryptocurrency)?`} />
              <YesNo name="foreign-account" value={details.foreignAccount} onChange={v => set('foreignAccount', v)}
                legend={`At any time during ${input.year}, did you${joint ? ' or your spouse' : ''} have a financial account in a foreign country, or signature authority over one? (Bank, savings, brokerage and mutual fund accounts count, whatever the balance.)`} />
              {details.foreignAccount === 'yes' && (
                <div className="space-y-3 border-l-2 pl-3">
                  <YesNo name="fbar" value={details.fbarRequired} onChange={v => set('fbarRequired', v)}
                    legend="Did your foreign accounts together exceed $10,000 at any time in the year, so that you must file FinCEN Form 114 (FBAR)?" />
                  {details.fbarRequired === 'yes' && <Field id="f-countries" label="Country or countries where the accounts are" placeholder="Ghana" value={details.foreignCountries} onChange={v => set('foreignCountries', v)} />}
                  <p className="text-xs text-gray-500">
                    The FBAR is a separate form that you file online at fincen.gov, not with your tax return. Larger foreign assets can also need Form 8938, which is not made here. Interest earned abroad is taxable: add it above.
                  </p>
                </div>
              )}
              <YesNo name="foreign-trust" value={details.foreignTrust} onChange={v => set('foreignTrust', v)}
                legend={`During ${input.year}, did you receive a distribution from a foreign trust, or were you the grantor of, or transferor to, one?`} />
              {blockingBox ? (
                <p className="text-sm text-amber-800">A 1099 you uploaded has an amount in a box these forms do not cover, so they cannot be made. See its card above.</p>
              ) : has1099s && (
                <YesNo name="other-boxes" value={details.otherBoxes} onChange={v => set('otherBoxes', v)}
                  legend="Do any of your 1099s have an amount in 1099-INT box 9 or 10, or 1099-DIV box 2b, 2c, 2d or 13?" />
              )}
              {!joint && investment > KIDDIE_TAX_LIMIT && (
                <YesNo name="under-parents" value={details.underParentsRate} onChange={v => set('underParentsRate', v)}
                  legend={`At the end of ${input.year}, was a parent of yours alive and were you under 18; or 18, or a full-time student aged 19 to 23, whose pay did not cover more than half of your own support?`} />
              )}
              {input.year >= 2026 && (
                <>
                  <YesNo name="work-you" value={details.workAuthorised.you} onChange={v => set('workAuthorised', { ...details.workAuthorised, you: v })}
                    legend="Are you a U.S. citizen, U.S. national, or an alien lawfully authorized to work in the U.S.?" />
                  {joint && <YesNo name="work-spouse" value={details.workAuthorised.spouse} onChange={v => set('workAuthorised', { ...details.workAuthorised, spouse: v })} legend="Is your spouse?" />}
                </>
              )}
            </div>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Direct deposit, if you are due a refund (optional)</legend>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field id="f-routing" label="Routing number" secret value={details.directDeposit.routing} onChange={v => deposit({ routing: v })} />
                <Field id="f-account" label="Account number" secret value={details.directDeposit.account} onChange={v => deposit({ account: v })} />
                <div className="space-y-1">
                  <Label htmlFor="f-type" className="text-xs">Account type</Label>
                  <select id="f-type" className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm" value={details.directDeposit.type} onChange={e => deposit({ type: e.target.value as 'checking' | 'savings' | '' })}>
                    <option value="">Choose</option><option value="checking">Checking</option><option value="savings">Savings</option>
                  </select>
                </div>
              </div>
            </fieldset>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Please confirm</legend>
              <Tick checked={details.confirmations.onlyW2Income} onChange={v => confirm('onlyW2Income', v)}>
                The W-2s, interest{hasSales ? ', dividends and stock sales' : ' and dividends'} entered above are all the income I{joint ? ' and my spouse' : ''} had in {input.year}, and all of it was mine{joint ? ' or theirs' : ''}. {hasSales ? 'I sold nothing else' : 'I sold no stock or property'}, had no self-employment or other income, made no estimated tax payments, and am taking the standard deduction.
              </Tick>
              {qualified && (
                <Tick checked={details.confirmations.heldShares} onChange={v => confirm('heldShares', v)}>
                  I held the shares that paid the qualified dividends for more than 60 days around each dividend date. (Long-term fund holders usually have; if you bought and sold quickly, check first.)
                </Tick>
              )}
              {separate && <Tick checked={details.confirmations.spouseNotItemizing} onChange={v => confirm('spouseNotItemizing', v)}>My spouse is not itemizing deductions on their own return.</Tick>}
            </fieldset>

            {tried && !result.ok && (
              <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="form-problems">
                <p className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4" aria-hidden="true" /> Before the form can be made:</p>
                <ul className="mt-1 list-disc pl-6 space-y-0.5">{result.problems.map(p => <li key={p}>{p}</li>)}</ul>
              </div>
            )}
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            <Button type="button" onClick={() => void download()} disabled={busy} className="bg-green-600 hover:bg-green-700">
              <Download className="h-4 w-4 mr-2" /> {busy ? 'Making your form…' : 'Download Form 1040 (PDF)'}
            </Button>
            {done && (
              <div role="status" className="rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900 space-y-1" data-testid="form-done">
                <p className="font-medium">Downloaded: {done}. The file contains your Social Security number, so keep it somewhere safe.</p>
                <ol className="list-decimal pl-5 space-y-0.5">
                  <li>Check every line against your W-2s{has1099s || hasSales ? ' and 1099s' : ''}. You are responsible for what you sign.</li>
                  <li>Print it, and sign and date page 2{joint ? ' (both of you)' : ''}. Unsigned returns are sent back.</li>
                  {claimsEic.any && <li>Refunds with the earned income credit are not sent before mid-February.</li>}
                  {claimsPay && <li>Keep the records behind your tips and overtime amounts, such as pay stubs and tip reports. You do not mail them.</li>}
                  <li>Attach a copy of each W-2 to the front.</li>
                  {result.ok && result.attach.map(text => <li key={text}>{text}</li>)}
                  <li>Mail it to the address for your state at <a className="underline" href="https://www.irs.gov/filing/where-to-file-paper-tax-returns-with-or-without-a-payment" target="_blank" rel="noreferrer">irs.gov (where to file)</a>. If you owe, you can pay at <a className="underline" href="https://www.irs.gov/payments" target="_blank" rel="noreferrer">irs.gov/payments</a>.</li>
                </ol>
              </div>
            )}
            <p className="text-xs text-gray-500">
              Amounts are rounded to whole dollars, as the IRS asks, so they can differ from the estimate above by a dollar or two (or by one Tax Table step). State returns are separate.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default Form1040Panel
