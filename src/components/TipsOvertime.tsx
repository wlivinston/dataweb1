import React from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { OVERTIME_METHODS, shownOnW2, type OvertimeMethod, type TipsOvertimeAnswers } from '@/lib/tax/tipsOvertime'
import { emptyPay, payOf, type PayDraft, type TipsOvertimeDraft } from '@/lib/tax/tipsOvertimeDrafts'
import type { FilingStatus } from '@/lib/tax/federalTables'

interface Props {
  year: number
  status: FilingStatus
  /** The W-2 cards that count on this return. */
  w2s: Array<{ id: number; name: string }>
  draft: TipsOvertimeDraft
  onChange: (draft: TipsOvertimeDraft) => void
  /** The deductions in the current estimate. */
  amounts: { tips: number; overtime: number }
}

const usd = (n: number) => `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`

/** The 2025-2028 deductions for tips and overtime: amounts per W-2, and who may claim them. */
const TipsOvertime: React.FC<Props> = ({ year, status, w2s, draft, onChange, amounts }) => {
  const joint = status === 'married_joint'
  const listed = shownOnW2(year)
  const setPay = (id: number, change: Partial<PayDraft>) =>
    onChange({ ...draft, pay: { ...draft.pay, [id]: { ...emptyPay(), ...draft.pay[id], ...change } } })
  const ask = (key: keyof TipsOvertimeAnswers, legend: React.ReactNode) => (
    <fieldset key={key} className="space-y-1">
      <legend className="text-sm">{legend}</legend>
      <div className="flex gap-4 text-sm">
        {(['yes', 'no'] as const).map(option => (
          <label key={option} className="flex items-center gap-1.5">
            <input type="radio" name={`to-${key}`} value={option} checked={draft.answers[key] === option} onChange={() => onChange({ ...draft, answers: { ...draft.answers, [key]: option } })} /> {option === 'yes' ? 'Yes' : 'No'}
          </label>
        ))}
      </div>
    </fieldset>
  )
  const box = (id: number, key: Exclude<keyof PayDraft, 'method'>, label: string, placeholder = '0.00') => (
    <div className="space-y-1">
      <Label htmlFor={`pay-${id}-${key}`} className="text-xs">{label}</Label>
      <Input id={`pay-${id}-${key}`} inputMode="decimal" placeholder={placeholder} value={draft.pay[id]?.[key] ?? ''} onChange={e => setPay(id, { [key]: e.target.value })} />
    </div>
  )
  const any = draft.tips || draft.overtime

  return (
    <Card data-testid="tips-overtime">
      <CardHeader className="pb-3"><CardTitle className="text-lg">Tips and overtime</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-gray-600">Part of what you earned from tips and overtime can be deducted, so it is not charged federal income tax. Uploading your W-2 fills in what is printed on it.</p>
        {status === 'married_separate' ? (
          <p className="text-sm text-gray-700">When married, these deductions need a joint return, so they are not included here.</p>
        ) : (
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.tips} onChange={e => onChange({ ...draft, tips: e.target.checked })} /> I{joint ? ' or my spouse' : ''} received tips</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.overtime} onChange={e => onChange({ ...draft, overtime: e.target.checked })} /> I{joint ? ' or my spouse' : ''} was paid overtime</label>
          </div>
        )}
        {any && status !== 'married_separate' && (
          <>
            {listed && (
              <p className="text-sm text-gray-600">
                For {year} only the amounts on your W-2 count. If a code is missing or wrong, ask your employer for a corrected W-2 (Form W-2c); your own records cannot be used.
              </p>
            )}
            {w2s.map(({ id, name }) => (
              <fieldset key={id} className="rounded-md border p-3 space-y-3">
                <legend className="px-1 text-sm font-medium">{name}</legend>
                {draft.tips && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {box(id, 'box7', 'Box 7: Social Security tips')}
                    {listed ? box(id, 'codeTP', 'Box 12, code TP: Cash tips') : box(id, 'otherTips', 'Tips that qualify, if not the box 7 amount', 'Same as box 7')}
                  </div>
                )}
                {draft.overtime && (listed ? (
                  <div className="grid gap-3 sm:grid-cols-2">{box(id, 'codeTT', 'Box 12, code TT: Qualified overtime')}</div>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {box(id, 'overtime', 'Overtime amount on your last pay stub or statement')}
                    <div className="space-y-1">
                      <Label htmlFor={`pay-${id}-method`} className="text-xs">What that amount is</Label>
                      <select id={`pay-${id}-method`} className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm" value={draft.pay[id]?.method ?? ''} onChange={e => setPay(id, { method: e.target.value as OvertimeMethod | '' })}>
                        <option value="">Choose</option>
                        {Object.entries(OVERTIME_METHODS).map(([key, m]) => <option key={key} value={key}>{m.label}</option>)}
                      </select>
                    </div>
                    {(payOf(draft, id, year).qualifiedOvertime ?? 0) > 0 && (
                      <p className="text-xs text-gray-600 sm:col-span-2">The part that counts: <strong>{usd(payOf(draft, id, year).qualifiedOvertime ?? 0)}</strong>, the extra half of time and a half.</p>
                    )}
                  </div>
                ))}
                {listed && <div className="grid gap-3 sm:grid-cols-2">{box(id, 'ein', 'Box b: Employer identification number (for the form)', '12-3456789')}</div>}
              </fieldset>
            ))}
            {draft.tips && !listed && (
              <p className="text-xs text-gray-500">Leave the second box empty to use box 7. Use it for an amount your employer shows in box 14 or on a statement, for the total of your monthly tip reports, or to leave out tips that do not qualify.</p>
            )}
            {draft.overtime && !listed && (
              <p className="text-xs text-gray-500">If no statement shows it, ask your employer. Failing that, use your hours over 40 a week x your regular hourly rate x 0.5, and choose &quot;Only the extra half&quot;. Keep the records you used.</p>
            )}
            <div className="space-y-3">
              {ask('validSsn', `${joint ? 'Does each of you who received this pay' : 'Do you'} have a Social Security number that is valid for work?`)}
              {draft.tips && (
                <>
                  {ask('listedOccupation', <>Were all the tips you entered earned in a job on the IRS list of tipped occupations? (Servers, bartenders, hairdressers, drivers and about 70 others: <a className="underline" href="https://www.irs.gov/TippedOccupations" target="_blank" rel="noreferrer">see the list</a>.{listed ? ' Box 14b of your W-2 shows the code; 000 is a job not on the list.' : ''})</>)}
                  {ask('voluntary', 'Were they all freely given, with the customer deciding the amount? (Automatic gratuities and service charges are not.)')}
                  {ask('allReported', 'Did you report all your tips to your employer, and is box 8 (allocated tips) empty?')}
                </>
              )}
              {draft.overtime && ask('flsa', 'Was all of that overtime required by federal law (the Fair Labor Standards Act)? Usually that is hourly pay for more than 40 hours in a week. Holiday or weekend extra pay, and overtime paid to exempt staff or only because of a state law or union contract, do not count.')}
            </div>
            {amounts.tips + amounts.overtime > 0 && (
              <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900">
                Deducted in your estimate: {[amounts.tips > 0 && `tips ${usd(amounts.tips)}`, amounts.overtime > 0 && `overtime ${usd(amounts.overtime)}`].filter(Boolean).join(', ')}.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default TipsOvertime
