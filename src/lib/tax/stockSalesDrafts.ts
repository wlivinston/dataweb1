// The stock sales card as typed on the tax page, and its amounts.

import { parseMoney } from '@/lib/money';
import type { CapitalInput, Reporting, Sale, Term } from './stockSales';

export type SaleAmount = 'proceeds' | 'cost' | 'correctCost' | 'washLoss' | 'federalWithheld';
export interface SaleDraft {
  id: number;
  kind: Sale['kind'];
  description: string;
  term: Term | '';
  reporting: Reporting | '';
  /** How the purchase date is given. */
  bought: 'date' | 'VARIOUS' | 'INHERITED';
  acquired: string;
  sold: string;
  /** The printed cost is wrong, so the right one is asked for. */
  costWrong: boolean;
  amounts: Record<SaleAmount, string>;
}

export interface StockSalesDraft {
  sales: SaleDraft[];
  carriedShort: string;
  carriedLong: string;
  special: CapitalInput['special'];
  otherWash: CapitalInput['otherWash'];
}

export const emptyStockSales = (): StockSalesDraft => ({ sales: [], carriedShort: '', carriedLong: '', special: '', otherWash: '' });
export const emptySale = (id: number, kind: Sale['kind']): SaleDraft => ({
  id, kind, description: '', term: '', reporting: '', bought: 'date', acquired: '', sold: '', costWrong: false,
  amounts: { proceeds: '', cost: '', correctCost: '', washLoss: '', federalWithheld: '' },
});

/** Only a single sale that came with a 1099-B can have its printed cost put right. */
export const canCorrectCost = (sale: SaleDraft): boolean => sale.kind === 'sale' && (sale.reporting === 'basis' || sale.reporting === 'noBasis');

const typed = (value: string) => value.trim() !== '';
const inUse = (sale: SaleDraft, key: SaleAmount) => key !== 'correctCost' || (sale.costWrong && canCorrectCost(sale));
const started = (sale: SaleDraft) => (Object.keys(sale.amounts) as SaleAmount[]).some(key => inUse(sale, key) && typed(sale.amounts[key]));

const LABELS: Record<SaleAmount, string> = {
  proceeds: 'proceeds', cost: 'cost', correctCost: 'correct cost', washLoss: 'wash sale loss', federalWithheld: 'tax withheld',
};

/** Boxes with something typed that is not an amount. */
export const unreadableSales = (draft: StockSalesDraft): string[] => [
  ...draft.sales.flatMap((sale, i) => (Object.keys(LABELS) as SaleAmount[])
    .filter(key => inUse(sale, key) && typed(sale.amounts[key]) && parseMoney(sale.amounts[key]) === null)
    .map(key => `${sale.description.trim() || `sale #${i + 1}`} ${LABELS[key]}`)),
  ...([['carriedShort', 'short-term loss carried over'], ['carriedLong', 'long-term loss carried over']] as const)
    .filter(([key]) => typed(draft[key]) && parseMoney(draft[key]) === null).map(([, label]) => label),
];

/** What the estimate works from. A card with no amounts yet is left out. */
export function capitalFrom(draft: StockSalesDraft): CapitalInput {
  const money = (value: string) => parseMoney(value) ?? 0;
  return {
    carryover: { short: money(draft.carriedShort), long: money(draft.carriedLong) },
    special: draft.special,
    otherWash: draft.otherWash,
    sales: draft.sales.filter(started).map(sale => ({
      kind: sale.kind,
      description: sale.description.trim(),
      term: sale.kind === 'sale' && sale.bought === 'INHERITED' ? 'long' : sale.term,
      reporting: sale.reporting,
      acquired: sale.kind === 'total' ? '' : sale.bought === 'date' ? sale.acquired : sale.bought,
      sold: sale.kind === 'total' ? '' : sale.sold,
      proceeds: money(sale.amounts.proceeds),
      cost: typed(sale.amounts.cost) ? money(sale.amounts.cost) : null,
      // Ticked as wrong but with no right cost yet: NaN, which is refused, not the wrong cost used quietly.
      correctCost: !inUse(sale, 'correctCost') ? null : typed(sale.amounts.correctCost) ? money(sale.amounts.correctCost) : Number.NaN,
      washLoss: money(sale.amounts.washLoss),
      federalWithheld: money(sale.amounts.federalWithheld),
    })),
  };
}
