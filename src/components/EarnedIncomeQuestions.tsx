import React from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { decideEic, eicQuestions, type EicAnswers } from '@/lib/tax/earnedIncomeCredit'
import type { FilingStatus } from '@/lib/tax/federalTables'

interface Props {
  year: number
  status: FilingStatus
  dependents: number
  answers: EicAnswers
  onChange: (answers: EicAnswers) => void
  /** The credit in the current estimate. */
  amount: number
}

/** The IRS's eligibility questions for the earned income credit, in plain words. */
const EarnedIncomeQuestions: React.FC<Props> = ({ year, status, dependents, answers, onChange, amount }) => {
  const joint = status === 'married_joint'
  const asked = eicQuestions(status, dependents, answers)
  const decision = decideEic(status, dependents, answers)
  const you = joint ? 'you and your spouse' : 'you'

  const text: Record<Exclude<keyof EicAnswers, 'qualifyingChildren'>, string> = {
    validSsns: `Do ${you} have a Social Security number that is valid for work?`,
    residentAllYear: `Were ${you} ${joint ? 'both ' : 'a '}U.S. citizen${joint ? 's' : ''} or resident${joint ? 's' : ''} for all of ${year}?`,
    anothersQualifyingChild: `Could you be someone else's qualifying child for ${year}? (For example, you lived with your parent and are under 19, or a full-time student under 24.)`,
    age25to64: `Were you${joint ? ' or your spouse' : ''} at least 25 and under 65 at the end of ${year}?`,
    mainHomeInUs: `Was your main home${joint ? ', and your spouse\'s,' : ''} in the United States for more than half of ${year}?`,
  }

  return (
    <Card data-testid="eic-questions">
      <CardHeader className="pb-3"><CardTitle className="text-lg">Earned income credit</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-gray-600">
          At this income you may be due this credit, which can be paid to you even if you owe no tax. Answer these to include it.
        </p>
        {asked.map(key => key === 'qualifyingChildren' ? (
          <div key={key} className="space-y-1">
            <Label htmlFor="eic-children" className="text-sm font-normal">How many of your dependents meet all of these?</Label>
            <ul id="eic-children-rules" className="list-disc space-y-0.5 pl-5 text-sm text-gray-600">
              <li>Your child, stepchild, foster child, brother or sister (step and half included), or a descendant of one of them, such as a grandchild or niece</li>
              <li>Lived with you in the U.S. for more than half of {year}</li>
              <li>At the end of {year}, younger than you{joint ? ' or your spouse' : ''} and under 19 (or under 24 and a full-time student); or any age if permanently and totally disabled</li>
              <li>Has a Social Security number that is valid for work</li>
              <li>Not filing a joint return, unless only to get a refund</li>
            </ul>
            <select
              id="eic-children"
              aria-describedby="eic-children-rules"
              className="w-40 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
              value={answers.qualifyingChildren !== null && answers.qualifyingChildren <= dependents ? answers.qualifyingChildren : ''}
              onChange={e => onChange({ ...answers, qualifyingChildren: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">Choose</option>
              {Array.from({ length: Math.min(dependents, 20) + 1 }, (_, n) => <option key={n} value={n}>{n === 0 ? 'None' : n}</option>)}
            </select>
          </div>
        ) : (
          <fieldset key={key} className="space-y-1">
            <legend className="text-sm">{text[key]}</legend>
            <div className="flex gap-4 text-sm">
              {(['yes', 'no'] as const).map(option => (
                <label key={option} className="flex items-center gap-1.5">
                  <input type="radio" name={`eic-${key}`} value={option} checked={answers[key] === option} onChange={() => onChange({ ...answers, [key]: option })} /> {option === 'yes' ? 'Yes' : 'No'}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        {decision.status === 'eligible' && amount > 0 && (
          <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900">
            Included in your estimate: <strong>${amount.toLocaleString()}</strong>. Only claim it if every answer is true: claiming it wrongly can bar you from it for 2 to 10 years.
          </p>
        )}
        {decision.status === 'eligible' && amount === 0 && <p role="status" className="text-sm text-gray-700">Your income is above the limit for that number of children.</p>}
        {decision.status === 'ineligible' && <p role="status" className="text-sm text-gray-700">Not included. {decision.reason}</p>}
        <p className="text-xs text-gray-500">
          If another person could also count the same child, only one of you can. A child who lived with you but is not your dependent is not covered here. Details: <a className="underline" href="https://www.irs.gov/eitc" target="_blank" rel="noreferrer">irs.gov/eitc</a>.
        </p>
      </CardContent>
    </Card>
  )
}

export default EarnedIncomeQuestions
