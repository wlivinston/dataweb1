import React from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { mayHoldLoss, SPECIAL_KINDS, termFromDates } from '@/lib/tax/stockSales'
import { canCorrectCost, capitalFrom, emptySale, type SaleAmount, type SaleDraft, type StockSalesDraft } from '@/lib/tax/stockSalesDrafts'

interface Props {
  year: number
  draft: StockSalesDraft
  onChange: (draft: StockSalesDraft) => void
}

const select = 'w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm'

/** Sales of stocks, funds and bonds, from Form 1099-B, and losses carried over from last year. */
const StockSales: React.FC<Props> = ({ year, draft, onChange }) => {
  const { sales } = draft
  const add = (kind: SaleDraft['kind']) => onChange({ ...draft, sales: [...sales, emptySale(Math.max(0, ...sales.map(s => s.id)) + 1, kind)] })
  const change = (id: number, update: Partial<SaleDraft>) => onChange({
    ...draft,
    sales: sales.map(sale => {
      if (sale.id !== id) return sale
      const next = { ...sale, ...update }
      // The dates settle the holding period until it is chosen otherwise by hand.
      // A date is typed digit by digit, so an earlier answer from half a date is replaced.
      const fromDates = sale.bought === 'date' ? termFromDates(sale.acquired, sale.sold) : null
      if (next.bought === 'date' && ('acquired' in update || 'sold' in update) && (sale.term === '' || sale.term === fromDates)) {
        next.term = termFromDates(next.acquired, next.sold) ?? ''
      }
      return next
    }),
  })
  const entered = capitalFrom(draft).sales

  const ask = (key: 'special' | 'otherWash', legend: React.ReactNode) => (
    <fieldset className="space-y-1">
      <legend className="text-sm">{legend}</legend>
      <div className="flex gap-4 text-sm">
        {(['yes', 'no'] as const).map(option => (
          <label key={option} className="flex items-center gap-1.5">
            <input type="radio" name={`sales-${key}`} value={option} checked={draft[key] === option} onChange={() => onChange({ ...draft, [key]: option })} /> {option === 'yes' ? 'Yes' : 'No'}
          </label>
        ))}
      </div>
    </fieldset>
  )

  const money = (sale: SaleDraft, key: SaleAmount, label: string) => (
    <div className="space-y-1">
      <Label htmlFor={`sale-${sale.id}-${key}`} className="text-xs">{label}</Label>
      <Input id={`sale-${sale.id}-${key}`} inputMode="decimal" placeholder="0.00" value={sale.amounts[key]} onChange={e => change(sale.id, { amounts: { ...sale.amounts, [key]: e.target.value } })} />
    </div>
  )

  return (
    <Card data-testid="stock-sales">
      <CardHeader className="pb-3"><CardTitle className="text-lg">Stock sales</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-gray-600">
          Stocks, funds and bonds you sold in {year}, from your broker&apos;s Form 1099-B. If the statement ends with a total for each category (such as &quot;short-term, basis reported to the IRS&quot;), enter those totals instead of every sale.
        </p>
        {sales.map(sale => {
          const single = sale.kind === 'sale'
          const id = `sale-${sale.id}`
          const inherited = single && sale.bought === 'INHERITED'
          return (
            <fieldset key={sale.id} className="space-y-3 rounded-md border p-3" data-testid={`stock-${sale.kind}`}>
              <legend className="px-1 text-sm font-medium">{single ? 'One sale' : 'Broker\'s total for a category'}</legend>
              <div className="flex items-end gap-2">
                <div className="flex-1 space-y-1">
                  <Label htmlFor={`${id}-description`} className="text-xs">{single ? 'What was sold (box 1a)' : 'Broker'}</Label>
                  <Input id={`${id}-description`} placeholder={single ? '100 sh. XYZ Co.' : 'Fidelity'} value={sale.description} onChange={e => change(sale.id, { description: e.target.value })} />
                </div>
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${sale.description || (single ? 'sale' : 'total')}`} onClick={() => onChange({ ...draft, sales: sales.filter(s => s.id !== sale.id) })}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {single && (
                  <>
                    <div className="space-y-1">
                      <Label htmlFor={`${id}-bought`} className="text-xs">Bought (box 1b)</Label>
                      <select id={`${id}-bought`} className={select} value={sale.bought} onChange={e => change(sale.id, { bought: e.target.value as SaleDraft['bought'] })}>
                        <option value="date">On one date</option><option value="VARIOUS">On various dates</option><option value="INHERITED">Inherited</option>
                      </select>
                      {sale.bought === 'date' && <Input type="date" aria-label="Date bought" value={sale.acquired} onChange={e => change(sale.id, { acquired: e.target.value })} />}
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${id}-sold`} className="text-xs">Date sold (box 1c)</Label>
                      <Input id={`${id}-sold`} type="date" value={sale.sold} onChange={e => change(sale.id, { sold: e.target.value })} />
                    </div>
                  </>
                )}
                <div className="space-y-1">
                  <Label htmlFor={`${id}-term`} className="text-xs">Held for (box 2)</Label>
                  <select id={`${id}-term`} className={select} value={inherited ? 'long' : sale.term} disabled={inherited} onChange={e => change(sale.id, { term: e.target.value as SaleDraft['term'] })}>
                    <option value="">Choose</option><option value="short">A year or less (short-term)</option><option value="long">More than a year (long-term)</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${id}-reporting`} className="text-xs">Cost reported to the IRS? (box 12)</Label>
                  <select id={`${id}-reporting`} className={select} value={sale.reporting} onChange={e => change(sale.id, { reporting: e.target.value as SaleDraft['reporting'] })}>
                    <option value="">Choose</option><option value="basis">Yes, basis reported</option><option value="noBasis">No, basis not reported</option>
                    {single && <option value="none">I got no 1099-B for this sale</option>}
                  </select>
                </div>
                {money(sale, 'proceeds', sale.reporting === 'none' ? 'Received, after selling fees' : 'Proceeds (box 1d)')}
                {money(sale, 'cost', sale.reporting === 'none' ? 'What it cost, with buying fees' : 'Cost or other basis (box 1e)')}
                {money(sale, 'washLoss', 'Wash sale loss disallowed (box 1g)')}
                {money(sale, 'federalWithheld', 'Federal tax withheld (box 4)')}
              </div>
              {canCorrectCost(sale) && (
                <div className="space-y-2">
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={sale.costWrong} onChange={e => change(sale.id, { costWrong: e.target.checked })} />
                    <span>The cost printed on my 1099-B is wrong. (Common with shares from an employer: the part already taxed as pay on your W-2 is often left out, and you would be taxed on it twice.)</span>
                  </label>
                  {sale.costWrong && money(sale, 'correctCost', 'Correct cost')}
                </div>
              )}
              {inherited && <p className="text-xs text-gray-500">The cost of inherited shares is usually their value on the date of death. They count as held for more than a year.</p>}
            </fieldset>
          )
        })}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => add('total')}><Plus className="h-4 w-4 mr-1" /> Add a broker&apos;s total</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => add('sale')}><Plus className="h-4 w-4 mr-1" /> Add one sale</Button>
        </div>
        {entered.length > 0 && (
          <div className="space-y-3 rounded-md border p-3" data-testid="sales-questions">
            {ask('special', <>
              Was any of this true of what you sold?
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-gray-700">{SPECIAL_KINDS.map(kind => <li key={kind}>{kind}</li>)}</ul>
            </>)}
            {mayHoldLoss(entered) && ask('otherWash', 'Did you sell anything at a loss and buy the same thing within 30 days before or after, in any account of yours (or your spouse\'s, or an IRA), that is not already in box 1g?')}
          </div>
        )}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Losses carried over from {year - 1}, if any</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {([['carriedShort', 'Short-term'], ['carriedLong', 'Long-term']] as const).map(([key, label]) => (
              <div key={key} className="space-y-1">
                <Label htmlFor={`sales-${key}`} className="text-xs">{label}</Label>
                <Input id={`sales-${key}`} inputMode="decimal" placeholder="0.00" value={draft[key]} onChange={e => onChange({ ...draft, [key]: e.target.value })} />
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500">
            If you lost more than {year - 1} let you use, the rest counts this year. It is on lines 8 and 13 of the Capital Loss Carryover Worksheet kept with your {year - 1} return.
          </p>
        </fieldset>
      </CardContent>
    </Card>
  )
}

export default StockSales
