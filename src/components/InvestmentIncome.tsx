import React from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FORM_1099, type Form1099Draft, type Form1099Kind } from '@/lib/tax/investmentDrafts'

interface Props {
  drafts: Form1099Draft[]
  onChange: (drafts: Form1099Draft[]) => void
}

/** Interest and dividends, typed in from Forms 1099-INT and 1099-DIV. */
const InvestmentIncome: React.FC<Props> = ({ drafts, onChange }) => {
  const add = (kind: Form1099Kind) => onChange([...drafts, { id: Math.max(0, ...drafts.map(d => d.id)) + 1, kind, payer: '', boxes: {} }])
  const change = (id: number, update: (draft: Form1099Draft) => Form1099Draft) => onChange(drafts.map(d => (d.id === id ? update(d) : d)))

  return (
    <Card data-testid="investment-income">
      <CardHeader className="pb-3"><CardTitle className="text-lg">Interest and dividends</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-gray-600">
          Add each Form 1099-INT or 1099-DIV from your bank or broker. Interest counts as income even if no form came: enter it in box 1. Leave a box empty if it is empty on your form.
        </p>
        {drafts.map(draft => {
          const { form, title, boxes } = FORM_1099[draft.kind]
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
              <div className="grid gap-3 sm:grid-cols-2">
                {boxes.map(({ key, box, label }) => (
                  <div key={key} className="space-y-1">
                    <Label htmlFor={`inv-${draft.id}-${key}`} className="text-xs">Box {box}: {label}</Label>
                    <Input
                      id={`inv-${draft.id}-${key}`}
                      inputMode="decimal"
                      placeholder="0.00"
                      value={draft.boxes[key] ?? ''}
                      onChange={e => change(draft.id, d => ({ ...d, boxes: { ...d.boxes, [key]: e.target.value } }))}
                    />
                  </div>
                ))}
              </div>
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
