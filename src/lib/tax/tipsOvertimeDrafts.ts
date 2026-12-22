// What is typed in the "Tips and overtime" card, and the amounts it stands for.
//
// 2025 and 2026 ask for different boxes, so each year has its own fields:
// changing the year must never turn one kind of amount into another.

import { parseMoney } from '@/lib/money';
import type { W2 } from './federalEstimate';
import { emptyTipsOvertimeAnswers, qualifiedOvertime, shownOnW2, type OvertimeMethod, type TipsOvertimeAnswers } from './tipsOvertime';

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
