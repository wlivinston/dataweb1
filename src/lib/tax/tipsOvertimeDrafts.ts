// What is typed in the "Tips and overtime" card, and the amounts it stands for.
//
// 2025 and 2026 ask for different boxes, so each year has its own fields:
// changing the year must never turn one kind of amount into another.

import { parseMoney } from '@/lib/money';
import type { W2 } from './federalEstimate';
import type { W2PayKey, W2Read } from './w2Parse';
import type { SavedW2Values } from '@/lib/taxDocuments';
import { einOf, emptyTipsOvertimeAnswers, qualifiedOvertime, shownOnW2, type OvertimeMethod, type TipsOvertimeAnswers } from './tipsOvertime';

export interface PayDraft {
  /** Box 7, Social Security tips. */
  box7: string;
  /** 2025: qualified tips when they are not the box 7 amount. */
  otherTips: string;
  /** 2026 on: box 12, code TP. */
  codeTP: string;
  /** 2025: an amount from a pay statement, and what it is. */
  overtime: string;
  method: OvertimeMethod | '';
  /** 2026 on: box 12, code TT. */
  codeTT: string;
  /** Box b, needed on the 2026 form. */
  ein: string;
}
export const emptyPay = (): PayDraft => ({ box7: '', otherTips: '', codeTP: '', overtime: '', method: '', codeTT: '', ein: '' });

export interface TipsOvertimeDraft {
  tips: boolean;
  overtime: boolean;
  answers: TipsOvertimeAnswers;
  /** By W-2 card. */
  pay: Record<number, PayDraft>;
}
export const emptyTipsOvertimeDraft = (): TipsOvertimeDraft => ({ tips: false, overtime: false, answers: emptyTipsOvertimeAnswers(), pay: {} });

const amount = (raw: string) => parseMoney(raw) ?? 0;

/** The extra W-2 amounts for one card. Nothing hidden from view is counted. */
export function payOf(draft: TipsOvertimeDraft, id: number, year: number): Pick<W2, 'socialSecurityTips' | 'qualifiedTips' | 'qualifiedOvertime' | 'ein'> {
  const pay = draft.pay[id] ?? emptyPay();
  const listed = shownOnW2(year);
  const ein = listed && (draft.tips || draft.overtime) ? { ein: pay.ein } : {};
  const tips = draft.tips
    ? { socialSecurityTips: amount(pay.box7), qualifiedTips: listed ? amount(pay.codeTP) : amount(pay.otherTips.trim() === '' ? pay.box7 : pay.otherTips) }
    : {};
  const overtime = draft.overtime
    ? { qualifiedOvertime: listed ? amount(pay.codeTT) : pay.method === '' ? 0 : qualifiedOvertime(amount(pay.overtime), pay.method) }
    : {};
  return { ...ein, ...tips, ...overtime };
}

/** Only the questions on screen are answered: unticking "tips" withdraws the tips answers. */
export const answersOf = (draft: TipsOvertimeDraft): TipsOvertimeAnswers => ({
  validSsn: draft.answers.validSsn,
  listedOccupation: draft.tips ? draft.answers.listedOccupation : '',
  voluntary: draft.tips ? draft.answers.voluntary : '',
  allReported: draft.tips ? draft.answers.allReported : '',
  flsa: draft.overtime ? draft.answers.flsa : '',
});

/** Fields with something typed that cannot be used. */
export function unusablePay(draft: TipsOvertimeDraft, ids: number[], year: number): string[] {
  const listed = shownOnW2(year);
  return ids.flatMap((id, index) => {
    const pay = draft.pay[id];
    if (!pay) return [];
    const fields: Array<[string, string]> = [
      ...(draft.tips ? [['box 7', pay.box7], listed ? ['box 12 code TP', pay.codeTP] : ['qualified tips', pay.otherTips]] as Array<[string, string]> : []),
      ...(draft.overtime ? [listed ? ['box 12 code TT', pay.codeTT] : ['overtime', pay.overtime]] as Array<[string, string]> : []),
    ];
    const bad = fields.filter(([, raw]) => raw.trim() !== '' && parseMoney(raw) === null).map(([name]) => `W-2 #${index + 1} ${name}`);
    if (draft.overtime && !listed && amount(pay.overtime) > 0 && pay.method === '') bad.push(`W-2 #${index + 1} overtime (choose what the amount is)`);
    return bad;
  });
}

/** The card's field for each amount read from a W-2. */
export const PAY_FIELD: Record<W2PayKey, 'box7' | 'codeTP' | 'codeTT'> = { socialSecurityTips: 'box7', codeTP: 'codeTP', codeTT: 'codeTT' };
const money = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Put new amounts on one W-2, opening the parts of the card that show them. */
function withPay(draft: TipsOvertimeDraft, id: number, change: Partial<PayDraft>, opened: { tips: boolean; overtime: boolean }): TipsOvertimeDraft {
  return {
    ...draft,
    tips: draft.tips || opened.tips,
    overtime: draft.overtime || opened.overtime,
    pay: { ...draft.pay, [id]: { ...emptyPay(), ...draft.pay[id], ...change } },
  };
}

/** What a file gave for one W-2. An amount that was seen but not read opens the card too, so it can be typed. */
export function fillPay(draft: TipsOvertimeDraft, id: number, read: Extract<W2Read, { ok: true }>): TipsOvertimeDraft {
  const change: Partial<PayDraft> = {};
  for (const key of Object.keys(read.pay) as W2PayKey[]) if (read.pay[key]!.value > 0) change[PAY_FIELD[key]] = money(read.pay[key]!.value);
  if (read.ein) change.ein = read.ein;
  // Codes TP and TT mean something only from 2026.
  const listed = read.year === null || shownOnW2(read.year);
  const there = (key: W2PayKey) => (key === 'socialSecurityTips' || listed) && (change[PAY_FIELD[key]] !== undefined || read.payUnread.includes(key));
  return withPay(draft, id, change, { tips: there('socialSecurityTips') || there('codeTP'), overtime: there('codeTT') });
}

/** Amounts seen in the file but not read, and still not typed. */
export const stillUnread = (draft: TipsOvertimeDraft, id: number, unread: W2PayKey[], year: number): W2PayKey[] =>
  unread.filter(key => (key === 'socialSecurityTips' || shownOnW2(year))
    && (key === 'codeTT' ? draft.overtime : draft.tips)
    && (draft.pay[id]?.[PAY_FIELD[key]] ?? '').trim() === '');

export type SavedPay = Pick<SavedW2Values, 'socialSecurityTips' | 'codeTP' | 'codeTT' | 'ein'>;

/** The W-2 amounts on the card to save, or what is wrong with them. Nothing hidden from view is saved. */
export function payToSave(draft: TipsOvertimeDraft, id: number, year: number): { ok: true; pay: SavedPay } | { ok: false; problem: string } {
  const pay = draft.pay[id] ?? emptyPay();
  const listed = shownOnW2(year);
  const out: SavedPay = {};
  const fields: Array<['socialSecurityTips' | 'codeTP' | 'codeTT', boolean]> = [['socialSecurityTips', draft.tips], ['codeTP', draft.tips && listed], ['codeTT', draft.overtime && listed]];
  for (const [key, shown] of fields) {
    const raw = pay[PAY_FIELD[key]].trim();
    if (!shown || raw === '') continue;
    const value = parseMoney(raw);
    if (value === null || value < 0) return { ok: false, problem: 'Fix the tips and overtime amounts that could not be read before saving.' };
    if (value > 0) out[key] = value;
  }
  if (listed && (draft.tips || draft.overtime) && pay.ein.trim() !== '') {
    const ein = einOf(pay.ein);
    if (!ein) return { ok: false, problem: 'The employer identification number (box b) has 9 digits, like 12-3456789. Fix it before saving.' };
    out.ein = ein;
  }
  return { ok: true, pay: out };
}

/** A saved W-2 put back on a card. */
export const applySavedPay = (draft: TipsOvertimeDraft, id: number, saved: SavedPay): TipsOvertimeDraft =>
  withPay(draft, id, {
    ...(saved.socialSecurityTips ? { box7: money(saved.socialSecurityTips) } : {}),
    ...(saved.codeTP ? { codeTP: money(saved.codeTP) } : {}),
    ...(saved.codeTT ? { codeTT: money(saved.codeTT) } : {}),
    ...(saved.ein ? { ein: saved.ein } : {}),
  }, { tips: Boolean(saved.socialSecurityTips || saved.codeTP), overtime: Boolean(saved.codeTT) });
