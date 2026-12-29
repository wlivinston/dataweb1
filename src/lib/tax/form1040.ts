// What goes on each line of Form 1040 and its schedules, or why it cannot be
// filled in.
//
// The amounts come from estimateFederalTax in whole-dollar mode - the same
// calculation the page shows, not a second copy of it. This file only lays
// them out on the official forms for the year (public/forms/<year>, field
// names in formFields.json) and collects what the forms ask for besides
// numbers.
//
// A return is refused, with every reason listed, when a line would be wrong
// or missing: this gets signed under penalty of perjury.

import { estimateFederalTax, type EstimateDetail, type TaxInput } from './federalEstimate';
import { FEDERAL_YEARS } from './federalTables';
import { KIDDIE_TAX_LIMIT, SCHEDULE_B_LIMIT } from './investmentIncome';
import { einOf, shownOnW2, type ClaimLines } from './tipsOvertime';
import { type Amounts, type Box, type Row8949, type Sale, type Term } from './stockSales';
import formFields from './formFields.json';

export type FormId = 'f1040' | 'f1040s1a' | 'f1040s2' | 'f1040s3' | 'f1040sb' | 'f1040sd' | 'f8949' | 'f1040sei' | 'f1040s8' | 'f8959' | 'f8960';

export interface PersonDetails {
  firstName: string;
  lastName: string;
  ssn: string;
  occupation: string;
}

export interface DependentDetails {
  kind: 'child' | 'other';
  firstName: string;
  lastName: string;
  ssn: string;
  relationship: string;
  /** Lived with the taxpayer, in the U.S., for more than half the year. */
  livedWithYou: boolean;
  /** Asked only for the earned income credit (Schedule EIC). */
  birthYear: string;
  student: boolean;
  disabled: boolean;
  /** Months lived with the taxpayer in the U.S.; "7" when over half the year but under 7. */
  months: string;
}

export const emptyDependent = (kind: 'child' | 'other'): DependentDetails => ({
  kind, firstName: '', lastName: '', ssn: '', relationship: '', livedWithYou: false, birthYear: '', student: false, disabled: false, months: '',
});

export interface FilingDetails {
  you: PersonDetails;
  spouse: PersonDetails;
  street: string;
  apt: string;
  city: string;
  state: string;
  zip: string;
  phone: string;
  mainHomeInUs: boolean;
  dependents: DependentDetails[];
  /** HOH/QSS: a qualifying child who is not a dependent. */
  qualifyingPersonName: string;
  digitalAssets: 'yes' | 'no' | '';
  /** 2026 on: citizen, national, or authorised to work. */
  workAuthorised: { you: 'yes' | 'no' | ''; spouse: 'yes' | 'no' | '' };
  directDeposit: { routing: string; account: string; type: 'checking' | 'savings' | '' };
  /** The IRS reduced or denied an earned income credit claimed before. */
  eicDeniedBefore: 'yes' | 'no' | '';
  /** Head of household while married: lived apart for the last 6 months (or legally separated). */
  marriedLivingApart: boolean;
  /** Schedule B Part III. A foreign account needs the schedule even with no interest. */
  foreignAccount: 'yes' | 'no' | '';
  /** Required to file FinCEN Form 114, and where the accounts are. */
  fbarRequired: 'yes' | 'no' | '';
  foreignCountries: string;
  foreignTrust: 'yes' | 'no' | '';
  /** The 1099s have amounts in boxes this page has no line for. */
  otherBoxes: 'yes' | 'no' | '';
  /** Investment income over the Form 8615 limit: young enough for a parent's rate to apply. */
  underParentsRate: 'yes' | 'no' | '';
  confirmations: { onlyW2Income: boolean; spouseNotItemizing: boolean; heldShares: boolean };
}

export const emptyPerson = (): PersonDetails => ({ firstName: '', lastName: '', ssn: '', occupation: '' });
export const emptyFilingDetails = (): FilingDetails => ({
  you: emptyPerson(), spouse: emptyPerson(), street: '', apt: '', city: '', state: '', zip: '', phone: '', mainHomeInUs: false,
  dependents: [], qualifyingPersonName: '', digitalAssets: '', workAuthorised: { you: '', spouse: '' },
  directDeposit: { routing: '', account: '', type: '' },
  eicDeniedBefore: '', marriedLivingApart: false,
  foreignAccount: '', fbarRequired: '', foreignCountries: '', foreignTrust: '', otherBoxes: '', underParentsRate: '',
  confirmations: { onlyW2Income: false, spouseNotItemizing: false, heldShares: false },
});

export interface FilledForm {
  id: FormId;
  title: string;
  /** Printed line number -> amount in whole dollars. */
  lines: Record<string, number>;
  text: Record<string, string>;
  checks: string[];
  /** The pages to include, from 1; all when left out. Form 8949 is a page per box. */
  pages?: number[];
}

export type BuiltReturn =
  | { ok: true; year: number; forms: FilledForm[]; refundOrOwed: number; attach: string[] }
  | { ok: false; problems: string[] };

export const digitsOf = (value: string): string => value.replace(/\D/g, '');

/** Why a Social Security number cannot be right, or null. */
export const ssnProblem = (value: string): string | null => {
  const ssn = digitsOf(value);
  if (ssn.length !== 9 || /[^\d\s-]/.test(value)) return 'must be 9 digits';
  if (ssn[0] === '9') return 'starts with 9, which is an ITIN; returns with an ITIN are not supported yet';
  if (ssn.startsWith('000') || ssn.startsWith('666') || ssn.slice(3, 5) === '00' || ssn.slice(5) === '0000') return 'is not a valid number';
  return null;
};

/** ABA routing numbers carry a checksum, so a mistyped one is caught. */
export const routingValid = (value: string): boolean => {
  if (!/^\d{9}$/.test(value)) return false;
  const d = [...value].map(Number);
  return (3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8])) % 10 === 0 && Number(value) > 0;
};

/** The forms' built-in font has Latin letters only. */
const printable = (text: string) => /^[\x20-\x7E\u00A1-\u00FF]*$/.test(text);

const dashed = (ssn: string) => ssn.replace(/^(\d{3})(\d{2})(\d{4})$/, '$1-$2-$3');

/**
 * Whether a dependent meets the credit's age test. The "younger than you"
 * part and the relationship are asked on the page.
 */
export const meetsEicAge = (person: DependentDetails, taxYear: number): boolean => {
  const age = taxYear - Number(person.birthYear);
  return person.disabled || age < 19 || (person.student && age < 24);
};

const MAX_DEPENDENTS = 4;

/** Rows printed on Schedule B lines 1 and 5. */
const INTEREST_ROWS = 14;
const DIVIDEND_ROWS = 15;

/** Rows printed on the 2026 Schedule 1-A, lines 4 and 16. */
const EMPLOYER_ROWS = 5;

/** Rows printed on each page of Form 8949. */
const SALE_ROWS = 11;
/** What fits in Form 8949 column (a), over two lines. */
const DESCRIPTION_LENGTH = 40;
const STATEMENT = ', see attached statement';

/** Whole dollars; a negative amount goes in parentheses, as the IRS prints it. */
export const printedAmount = (amount: number): string =>
  amount < 0 ? `(${(-amount).toLocaleString('en-US')})` : amount.toLocaleString('en-US');

const printedDate = (iso: string) => iso.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$2/$3/$1');

const payersOf = (input: TaxInput) => ({
  interest: (input.interest ?? []).map(f => ({ payer: f.payer.trim(), amount: f.interest + f.treasury })).filter(f => f.amount > 0),
  dividends: (input.dividends ?? []).map(f => ({ payer: f.payer.trim(), amount: f.ordinary })).filter(f => f.amount > 0),
});
const totalOf = (rows: Array<{ amount: number }>) => Math.round(rows.reduce((sum, row) => sum + row.amount * 100, 0)) / 100;

const describe = (sale: Sale) => `${sale.description.trim()}${sale.kind === 'total' ? STATEMENT : ''}`;

export function buildReturn(input: TaxInput, details: FilingDetails): BuiltReturn {
  const problems: string[] = [];
  const payers = payersOf(input);
  const needsScheduleB = totalOf(payers.interest) > SCHEDULE_B_LIMIT || totalOf(payers.dividends) > SCHEDULE_B_LIMIT || details.foreignAccount === 'yes';
  const estimate = estimateFederalTax({ ...input, wholeDollars: true, listPayers: needsScheduleB });
  if (!estimate.ok) return { ok: false, problems: [estimate.refusal] };
  const { year, filingStatus: status } = input;
  const maps = (formFields as Record<string, unknown>)[String(year)];
  if (!maps) return { ok: false, problems: [`The ${year} forms are not available here yet.`] };
  const d: EstimateDetail = estimate.detail;
  const joint = status === 'married_joint';
  const separate = status === 'married_separate';

  // --- People -------------------------------------------------------------
  const ssns = new Map<string, string>();
  const checkPerson = (who: string, person: { firstName: string; lastName: string; ssn: string }) => {
    if (!person.firstName.trim() || !person.lastName.trim()) problems.push(`${who}: enter the first and last name.`);
    const wrong = ssnProblem(person.ssn);
    if (wrong) {
      problems.push(`${who}: the Social Security number ${wrong}.`);
      return;
    }
    const ssn = digitsOf(person.ssn);
    if (ssns.has(ssn)) problems.push(`${who} and ${ssns.get(ssn)} have the same Social Security number.`);
    ssns.set(ssn, who);
  };
  checkPerson('You', details.you);
  if (joint || separate) checkPerson('Your spouse', details.spouse);
  if (!details.street.trim() || !details.city.trim()) problems.push('Enter your street address and city.');
  if (!/^[A-Za-z]{2}$/.test(details.state.trim())) problems.push('Enter the state as two letters, such as MD.');
  if (!/^\d{5}(-\d{4})?$/.test(details.zip.trim())) problems.push('Enter a 5-digit ZIP code.');

  // --- Dependents ---------------------------------------------------------
  const children = details.dependents.filter(p => p.kind === 'child');
  const others = details.dependents.filter(p => p.kind === 'other');
  if (children.length !== input.qualifyingChildren || others.length !== input.otherDependents) {
    problems.push(`The estimate counts ${input.qualifyingChildren} children and ${input.otherDependents} other dependents; enter the details of each.`);
  }
  if (details.dependents.length > MAX_DEPENDENTS) problems.push('More than four dependents need an extra statement, which is not produced yet.');
  details.dependents.forEach((person, i) => {
    const who = `Dependent ${i + 1}`;
    checkPerson(who, person);
    if (!person.relationship.trim()) problems.push(`${who}: enter the relationship to you.`);
    if (person.kind === 'child' && !person.livedWithYou) {
      problems.push(`${who}: a child who did not live with you in the U.S. for more than half the year needs Form 8332 or other rules not covered here.`);
    }
  });
  const needsQualifyingPerson = (status === 'head_of_household' || status === 'surviving_spouse') && details.dependents.length === 0;
  if (needsQualifyingPerson && !details.qualifyingPersonName.trim()) {
    problems.push('Head of household and qualifying surviving spouse need a dependent, or the name of the qualifying child.');
  }

  // --- Questions the form asks ---------------------------------------------
  if (details.digitalAssets === '') problems.push('Answer the digital assets question.');
  if (details.digitalAssets === 'yes') problems.push('You had digital asset transactions. They can be taxable income, which is not covered here.');
  if (year >= 2026) {
    if (!details.workAuthorised.you || (joint && !details.workAuthorised.spouse)) {
      problems.push('Answer the citizenship or work authorization question.');
    }
  }
  if (!details.confirmations.onlyW2Income) problems.push('Confirm that what you entered is all your income and that you take the standard deduction.');
  if (separate && !details.confirmations.spouseNotItemizing) {
    problems.push('Confirm that your spouse is not itemizing deductions; if they are, you cannot take the standard deduction.');
  }

  // --- Interest, dividends and foreign accounts ------------------------------
  if (details.foreignAccount === '' || details.foreignTrust === '') problems.push('Answer the questions about foreign accounts and foreign trusts.');
  if (details.foreignTrust === 'yes') problems.push('A foreign trust usually needs Form 3520 and other rules that are not covered here.');
  if (details.foreignAccount === 'yes') {
    if (details.fbarRequired === '') problems.push('Say whether you must file FinCEN Form 114 (FBAR) for your foreign accounts.');
    if (details.fbarRequired === 'yes' && !details.foreignCountries.trim()) problems.push('Enter the country or countries where your foreign accounts are.');
    if (details.foreignCountries.trim().length > 45) problems.push('The list of foreign countries is too long for Schedule B; a separate statement is not produced yet.');
  }
  if ((input.interest ?? []).length + (input.dividends ?? []).length > 0) {
    if (details.otherBoxes === '') problems.push('Say whether your 1099s have amounts in the boxes this page does not cover.');
    if (details.otherBoxes === 'yes') problems.push('Your 1099s have amounts in boxes that need forms not covered here, such as Form 6251 or the 28% rate worksheet.');
  }
  if (d.qualifiedDividends > 0 && !details.confirmations.heldShares) problems.push('Confirm that you held the shares long enough for the dividends to be qualified.');
  // --- Stock sales ------------------------------------------------------------
  const listedSales = d.scheduleD?.rows ?? [];
  if (listedSales.length > 0 && !('f8949' in (maps as object))) {
    problems.push(`Some of your sales have to be listed on Form 8949, and the IRS has not published the ${year} form in final form yet. Sales whose cost the broker reported, with nothing to correct, do not need it.`);
  }
  listedSales.forEach(({ sale }) => {
    const name = sale.description.trim() || 'A sale';
    const label = describe(sale);
    if (!sale.description.trim()) problems.push(sale.kind === 'total' ? 'Enter the broker\'s name for each total. Form 8949 lists it.' : 'Describe each sale, such as "100 sh. XYZ Co.". Form 8949 lists them.');
    if (label.length > DESCRIPTION_LENGTH) problems.push(`${name}: too long for Form 8949. Shorten it to ${DESCRIPTION_LENGTH - (label.length - sale.description.trim().length)} characters.`);
    if (sale.kind === 'sale' && (!sale.acquired || !sale.sold)) problems.push(`${name}: enter when it was bought and sold. Form 8949 lists both dates.`);
  });

  if (!joint && d.investmentIncome > KIDDIE_TAX_LIMIT) {
    if (details.underParentsRate === '') problems.push('Answer the question about your age and support.');
    if (details.underParentsRate === 'yes') problems.push('Your investment income may be taxed at your parents\' rate, which needs Form 8615. It is not covered here.');
  }
  if (needsScheduleB) {
    if ([...payers.interest, ...payers.dividends].some(f => !f.payer)) problems.push('Enter the payer\'s name on each 1099. Schedule B lists them.');
    if ([...payers.interest, ...payers.dividends].some(f => f.payer.length > 60)) problems.push('A payer\'s name is too long for Schedule B. Shorten it.');
    if (payers.interest.length > INTEREST_ROWS || payers.dividends.length > DIVIDEND_ROWS) {
      problems.push(`Schedule B has room for ${INTEREST_ROWS} payers of interest and ${DIVIDEND_ROWS} of dividends. A continuation statement is not produced yet.`);
    }
  }

  // --- Tips and overtime ------------------------------------------------------
  if (d.tipsStatus === 'unanswered') problems.push('Answer the questions about your tips above, or remove the tips.');
  if (d.overtimeStatus === 'unanswered') problems.push('Answer the questions about your overtime above, or remove the overtime.');
  const tipJobs = d.tips ? input.w2s.filter(w => (w.qualifiedTips ?? 0) > 0) : [];
  const overtimeJobs = d.overtime ? input.w2s.filter(w => (w.qualifiedOvertime ?? 0) > 0) : [];
  if (shownOnW2(year)) {
    const jobs = [...new Set([...tipJobs, ...overtimeJobs])];
    if (jobs.some(w => !w.employer?.trim())) problems.push('Enter the employer\'s name on each W-2 with tips or overtime. Schedule 1-A lists them.');
    if (jobs.some(w => (w.employer ?? '').trim().length > 45)) problems.push('An employer\'s name is too long for Schedule 1-A. Shorten it.');
    if (jobs.some(w => einOf(w.ein) === null)) problems.push('Enter the employer identification number (W-2 box b, 9 digits) for each W-2 with tips or overtime.');
    if (tipJobs.length > EMPLOYER_ROWS || overtimeJobs.length > EMPLOYER_ROWS) problems.push('Schedule 1-A has room for five employers. An extra schedule is not produced yet.');
  }

  // --- Situations the forms need more for ------------------------------------
  if (d.mayQualifyForEic && !separate && d.eicStatus === 'unanswered') {
    problems.push('At this income you may be owed the earned income credit. Answer its questions above first.');
  }
  if (input.eic?.residentAllYear === 'no') {
    problems.push('Someone who was not a U.S. citizen or resident all year files Form 1040-NR or a dual-status return, which is not covered here.');
  }
  if (separate && input.qualifyingChildren >= 3 && d.earnedPart < Math.min(d.childCreditAfterPhaseOut - d.nonrefundable, d.childRefundCap)) {
    problems.push('With three or more children on a separate return at this income, Schedule 8812 Part II-B depends on the earned income credit, which is not worked out for separate returns.');
  }
  if ((d.refundable > 0 || d.eic > 0) && year >= 2026) {
    problems.push('For 2026 the earned income credit and the refundable child tax credit need the new Schedule 3-A, which the IRS has not published in final form.');
  }
  // --- Earned income credit --------------------------------------------------
  const eicChildren: DependentDetails[] = [];
  if (d.eic > 0) {
    if (details.eicDeniedBefore === '') problems.push('Say whether the IRS has ever reduced or denied your earned income credit.');
    if (details.eicDeniedBefore === 'yes') problems.push('After the IRS reduced or denied the earned income credit, claiming it again usually needs Form 8862, which is not produced here.');
    if (status === 'head_of_household' && details.marriedLivingApart && d.eicChildren === 0) {
      problems.push('If you are married and not filing jointly, the earned income credit needs a qualifying child. Change your answers to its questions.');
    }
    if (!details.mainHomeInUs) problems.push('The earned income credit needs your main home to have been in the U.S. for more than half the year. Tick that box if it was.');
    if (d.eicChildren > 0) {
      details.dependents.forEach((person, i) => {
        const who = `Dependent ${i + 1}`;
        const born = Number(person.birthYear);
        const months = Number(person.months);
        if (!/^\d{4}$/.test(person.birthYear) || born > year || born < year - 120) { problems.push(`${who}: enter the year of birth.`); return; }
        if (person.livedWithYou && (!Number.isInteger(months) || months < 7 || months > 12)) {
          problems.push(`${who}: enter the months lived with you, 7 to 12 (7 if more than half the year but under 7 months; 12 if born during the year).`);
          return;
        }
        if (person.livedWithYou && meetsEicAge(person, year)) eicChildren.push(person);
      });
      const complete = details.dependents.every(p => /^\d{4}$/.test(p.birthYear));
      if (complete && eicChildren.length !== d.eicChildren) {
        problems.push(`You answered that ${d.eicChildren} of your dependents qualify for the earned income credit, but the details fit ${eicChildren.length}. A qualifying child is under 19, a full-time student under 24, or permanently disabled, and lived with you for more than half the year.`);
      }
    }
  }
  details.dependents.forEach((person, i) => {
    if (person.kind === 'child' && /^\d{4}$/.test(person.birthYear) && year - Number(person.birthYear) >= 17) {
      problems.push(`Dependent ${i + 1}: born in ${person.birthYear}, so not under 17 at the end of ${year}. Count them as an other dependent instead.`);
    }
  });

  const deposit = details.directDeposit;
  const refund = estimate.refundOrOwed > 0;
  const wantsDeposit = refund && Boolean(deposit.routing.trim() || deposit.account.trim());
  if (wantsDeposit) {
    if (!routingValid(deposit.routing.trim())) problems.push('The bank routing number is not valid. Check the 9 digits.');
    if (!/^[A-Za-z0-9-]{1,17}$/.test(deposit.account.trim())) problems.push('Enter the bank account number (up to 17 characters).');
    if (!deposit.type) problems.push('Choose checking or savings for the refund.');
  }

  const everything = [
    details.you, ...(joint || separate ? [details.spouse] : []), ...details.dependents,
  ].flatMap(p => [p.firstName, p.lastName, 'occupation' in p ? p.occupation : p.relationship]);
  everything.push(details.foreignCountries, ...payers.interest.map(f => f.payer), ...payers.dividends.map(f => f.payer), ...[...tipJobs, ...overtimeJobs].map(w => w.employer ?? ''), ...listedSales.map(r => r.sale.description));
  if (![...everything, details.street, details.apt, details.city, details.qualifyingPersonName].every(printable)) {
    problems.push('Some text uses letters the IRS form cannot print. For names, use the spelling on the Social Security card.');
  }
  if (problems.length > 0) return { ok: false, problems };

  // --- Form 1040 ----------------------------------------------------------
  const forms: FilledForm[] = [];
  const ssn = digitsOf(details.you.ssn);
  const full = (p: { firstName: string; lastName: string }) => `${p.firstName.trim()} ${p.lastName.trim()}`;
  const header = { name: joint ? `${full(details.you)} & ${full(details.spouse)}` : full(details.you), ssn: dashed(ssn) };

  const taxAfterCredits = d.tax - d.nonrefundable;
  const withheldTotal = d.withheld + d.withheldOn1099s + d.additionalMedicareWithheld;
  const otherTaxes = d.additionalMedicare + d.netInvestmentTax;
  const otherPayments = d.eic + d.refundable + d.excessSocialSecurity;
  const deductions = d.standardDeduction + d.additionalDeductions;
  const balance = d.totalPayments - d.totalTax;

  const lines: Record<string, number> = {
    '1a': d.wages, '1z': d.wages, '9': d.agi, '11a': d.agi, '11b': d.agi,
    '12e': d.standardDeduction, '14': deductions, '15': d.taxable, '16': d.tax, '18': d.tax, '22': taxAfterCredits,
    '25a': d.withheld, '25d': withheldTotal, '33': d.totalPayments,
    ...(year >= 2026 ? { '24a': d.totalTax, '24c': d.totalTax } : { '24': d.totalTax }),
  };
  if (d.additionalDeductions > 0) lines[year >= 2026 ? '13a' : '13b'] = d.additionalDeductions;
  if (d.nonrefundable > 0) { lines['19'] = d.nonrefundable; lines['21'] = d.nonrefundable; }
  if (otherTaxes > 0) lines['23'] = otherTaxes;
  if (d.taxExemptInterest > 0) lines['2a'] = d.taxExemptInterest;
  if (d.interest > 0) lines['2b'] = d.interest;
  if (d.qualifiedDividends > 0) lines['3a'] = d.qualifiedDividends;
  if (d.dividends > 0) lines['3b'] = d.dividends;
  if (d.scheduleD || d.capitalGains > 0) lines['7a'] = d.capitalGains;
  if (d.withheldOn1099s > 0) lines['25b'] = d.withheldOn1099s;
  if (d.additionalMedicareWithheld > 0) lines['25c'] = d.additionalMedicareWithheld;
  if (d.eic > 0) lines['27a'] = d.eic;
  if (d.refundable > 0) lines['28'] = d.refundable;
  if (d.excessSocialSecurity > 0) lines['31'] = d.excessSocialSecurity;
  if (otherPayments > 0) {
    if (year >= 2026) { lines['32a'] = otherPayments; lines['32c'] = otherPayments; } else lines['32'] = otherPayments;
  }
  if (balance > 0) { lines['34'] = balance; lines['35a'] = balance; }
  if (balance < 0) lines['37'] = -balance;

  const text: Record<string, string> = {
    first: details.you.firstName.trim(), last: details.you.lastName.trim(), ssn,
    street: details.street.trim(), apt: details.apt.trim(), city: details.city.trim(), state: details.state.trim().toUpperCase(), zip: details.zip.trim(),
    occupation: details.you.occupation.trim(), phone: details.phone.trim(),
  };
  const checks: string[] = [status, 'digitalNo', 'designeeNo'];
  if (details.mainHomeInUs) checks.push('usHome');
  if (d.eicTick27c) checks.push('noEic');
  // Capital gain distributions alone do not need Schedule D (line 7a, Exception 1).
  if (!d.scheduleD && d.capitalGains > 0) checks.push('noScheduleD');
  if (status === 'head_of_household' && details.marriedLivingApart) checks.push('separated');
  if (joint) {
    text.spouseFirst = details.spouse.firstName.trim();
    text.spouseLast = details.spouse.lastName.trim();
    text.spouseOccupation = details.spouse.occupation.trim();
  }
  if (joint || separate) text.spouseSsn = digitsOf(details.spouse.ssn);
  if (separate) text.mfsSpouseName = full(details.spouse);
  if (needsQualifyingPerson) text.qualifyingName = details.qualifyingPersonName.trim();
  if (year >= 2026) {
    checks.push(details.workAuthorised.you === 'yes' ? 'youWorkYes' : 'youWorkNo');
    if (joint) checks.push(details.workAuthorised.spouse === 'yes' ? 'spouseWorkYes' : 'spouseWorkNo');
  }
  if (input.taxpayer.age65OrOlder) checks.push('you65');
  if (input.taxpayer.blind) checks.push('youBlind');
  if (joint && input.spouse?.age65OrOlder) checks.push('spouse65');
  if (joint && input.spouse?.blind) checks.push('spouseBlind');
  details.dependents.forEach((person, i) => {
    const n = i + 1;
    text[`depFirst${n}`] = person.firstName.trim();
    text[`depLast${n}`] = person.lastName.trim();
    text[`depSsn${n}`] = digitsOf(person.ssn);
    text[`depRelation${n}`] = person.relationship.trim();
    if (person.livedWithYou) checks.push(`depLived${n}`, `depUs${n}`);
    if (person.student) checks.push(`depStudent${n}`);
    if (person.disabled) checks.push(`depDisabled${n}`);
    checks.push(person.kind === 'child' ? `depChild${n}` : `depOther${n}`);
  });
  if (wantsDeposit) {
    text.routing = deposit.routing.trim();
    text.account = deposit.account.trim();
    checks.push(deposit.type);
  }
  forms.push({ id: 'f1040', title: `Form 1040 (${year})`, lines, text, checks });

  // --- Schedules, in the IRS attachment order -------------------------------
  if (d.additionalDeductions > 0) {
    const listed = shownOnW2(year);
    const s1a: Record<string, number> = { '1': d.agi, '3': d.agi, [year >= 2026 ? '44' : '38']: d.additionalDeductions };
    const s1aText: Record<string, string> = { ...header };
    /** The seven lines from the yearly maximum to the deduction, in form order. */
    const limits = (worked: ClaimLines, first: number) => {
      const values = [worked.capped, d.agi, worked.threshold, worked.over, worked.thousands, worked.reduction, worked.deduction];
      values.forEach((value, i) => { if (worked.over > 0 || i < 3 || i === 6) s1a[String(first + i)] = value; });
    };
    const whole = (amount: number) => (Math.floor((Math.round(amount * 100) + 50) / 100)).toLocaleString('en-US');
    if (d.tips) {
      if (listed) {
        tipJobs.forEach((w, i) => {
          const amount = whole(w.qualifiedTips ?? 0);
          Object.assign(s1aText, { [`tipName${i + 1}`]: w.employer!.trim(), [`tipEin${i + 1}`]: einOf(w.ein)!, [`tipW2${i + 1}`]: amount, [`tipForm4137${i + 1}`]: '0', [`tipAmount${i + 1}`]: amount });
        });
        Object.assign(s1a, { '5': d.tips.received, '8': d.tips.received });
        limits(d.tips, 9);
      } else {
        // With more than one employer lines 4a and 4b are -0- and 4c is the worksheet's total.
        Object.assign(s1a, { '4a': tipJobs.length > 1 ? 0 : d.tips.received, '4b': 0, '4c': d.tips.received, '6': d.tips.received });
        limits(d.tips, 7);
      }
    }
    if (d.overtime) {
      if (listed) {
        overtimeJobs.forEach((w, i) => {
          Object.assign(s1aText, { [`otName${i + 1}`]: w.employer!.trim(), [`otEin${i + 1}`]: einOf(w.ein)!, [`otAmount${i + 1}`]: whole(w.qualifiedOvertime ?? 0) });
        });
        Object.assign(s1a, { '17': d.overtime.received, '20': d.overtime.received });
        limits(d.overtime, 21);
      } else {
        Object.assign(s1a, { '14a': d.overtime.received, '14c': d.overtime.received });
        limits(d.overtime, 15);
      }
    }
    if (d.seniorTotal > 0) {
      const over = Math.max(0, d.agi - d.seniorStart);
      const you = input.taxpayer.age65OrOlder ? d.seniorEach : 0;
      const spouse = joint && input.spouse?.age65OrOlder ? d.seniorEach : 0;
      const part = [d.agi, d.seniorStart, over, d.seniorReduction, d.seniorEach, you, spouse, d.seniorTotal];
      const numbers = year >= 2026
        ? ['37', '38', '39', '40', '41', '42a', '42b', '43']
        : ['31', '32', '33', '34', '35', '36a', '36b', '37'];
      numbers.forEach((line, i) => { if (part[i] !== 0) s1a[line] = part[i]; });
    }
    forms.push({ id: 'f1040s1a', title: 'Schedule 1-A', lines: s1a, text: s1aText, checks: [] });
  }
  if (otherTaxes > 0) {
    const medicare = d.additionalMedicare;
    const investment = d.netInvestmentTax;
    const s2: Record<string, number> = { '21': otherTaxes };
    if (medicare > 0) Object.assign(s2, year >= 2026 ? { '17b': medicare, '17d': medicare, '20': medicare } : { '11': medicare });
    if (investment > 0) Object.assign(s2, year >= 2026 ? { '6': investment, '15': investment } : { '12': investment });
    forms.push({ id: 'f1040s2', title: 'Schedule 2', text: header, checks: [], lines: s2 });
  }
  if (d.excessSocialSecurity > 0) {
    forms.push({ id: 'f1040s3', title: 'Schedule 3', text: header, checks: [], lines: { '11': d.excessSocialSecurity, '15': d.excessSocialSecurity } });
  }
  if (needsScheduleB) {
    const sb: Record<string, string> = { ...header };
    const list = (rows: typeof payers.interest, name: string) => rows.forEach((row, i) => {
      sb[`${name}${i + 1}`] = row.payer;
      sb[`${name}Amount${i + 1}`] = Math.floor((Math.round(row.amount * 100) + 50) / 100).toLocaleString('en-US');
    });
    list(payers.interest, 'int');
    list(payers.dividends, 'div');
    const sbChecks = [details.foreignAccount === 'yes' ? 'foreignYes' : 'foreignNo', 'trustNo'];
    if (details.foreignAccount === 'yes') {
      sbChecks.push(details.fbarRequired === 'yes' ? 'fbarYes' : 'fbarNo');
      if (details.fbarRequired === 'yes') sb.country = details.foreignCountries.trim();
    }
    const sbLines: Record<string, number> = {};
    if (d.interest > 0) Object.assign(sbLines, { '2': d.interest, '4': d.interest });
    if (d.dividends > 0) sbLines['6'] = d.dividends;
    forms.push({ id: 'f1040sb', title: 'Schedule B', lines: sbLines, text: sb, checks: sbChecks });
  }
  if (d.scheduleD) {
    const s = d.scheduleD;
    const sd: Record<string, string> = { ...header };
    const inDollars = (cents: number) => printedAmount(cents / 100);
    const row = (line: string, amounts: Amounts | null | undefined, adjusted: boolean) => {
      if (!amounts) return;
      sd[`${line}d`] = inDollars(amounts.proceeds);
      sd[`${line}e`] = inDollars(amounts.cost);
      if (adjusted && amounts.adjustment !== 0) sd[`${line}g`] = inDollars(amounts.adjustment);
      sd[`${line}h`] = inDollars(amounts.gain);
    };
    row('1a', s.direct.short, false);
    row('8a', s.direct.long, false);
    for (const [box, line] of [['A', '1b'], ['B', '2'], ['C', '3'], ['D', '8b'], ['E', '9'], ['F', '10']] as const) row(line, s.totals[box], true);
    // The parentheses on these lines are printed on the form.
    if (s.carriedShort > 0) sd['6'] = inDollars(s.carriedShort);
    if (s.carriedLong > 0) sd['14'] = inDollars(s.carriedLong);
    const sdLines: Record<string, number> = { '7': s.short / 100, '15': s.long / 100, '16': s.net / 100 };
    if (s.distributions > 0) sdLines['13'] = s.distributions / 100;
    const sdChecks = ['qofNo'];
    const bothGains = s.long > 0 && s.net > 0;
    if (s.net > 0) sdChecks.push(bothGains ? 'gainsYes' : 'gainsNo');
    if (bothGains) sdChecks.push('ordinaryYes');
    else sdChecks.push(d.qualifiedDividends > 0 ? 'qualifiedYes' : 'qualifiedNo');
    if (s.net < 0) sd['21'] = inDollars(-s.line7a);
    forms.push({ id: 'f1040sd', title: 'Schedule D', lines: sdLines, text: sd, checks: sdChecks });

    // A page holds one box and eleven sales; each page has its own totals.
    const pagesFor = (boxes: Box[]) => boxes.flatMap(box => {
      const all = s.rows.filter(r => r.box === box);
      return Array.from({ length: Math.ceil(all.length / SALE_ROWS) }, (_, i) => ({ box, rows: all.slice(i * SALE_ROWS, (i + 1) * SALE_ROWS) }));
    });
    const sides: Record<Term, Array<{ box: Box; rows: Row8949[] }>> = { short: pagesFor(['A', 'B', 'C']), long: pagesFor(['D', 'E', 'F']) };
    for (let copy = 0; copy < Math.max(sides.short.length, sides.long.length); copy++) {
      const text8949: Record<string, string> = {};
      const checks8949: string[] = [];
      const pages: number[] = [];
      for (const [page, side] of [[1, sides.short[copy]], [2, sides.long[copy]]] as const) {
        if (!side) continue;
        pages.push(page);
        text8949[`name${page}`] = header.name;
        text8949[`ssn${page}`] = header.ssn;
        checks8949.push(`box${side.box}`);
        const total: Amounts = { proceeds: 0, cost: 0, adjustment: 0, gain: 0 };
        side.rows.forEach((r, i) => {
          const at = `p${page}r${i + 1}`;
          text8949[`${at}a`] = describe(r.sale);
          if (r.sale.kind === 'sale') {
            text8949[`${at}b`] = printedDate(r.sale.acquired);
            text8949[`${at}c`] = printedDate(r.sale.sold);
          }
          text8949[`${at}d`] = inDollars(r.proceeds);
          text8949[`${at}e`] = inDollars(r.cost);
          if (r.code) text8949[`${at}f`] = r.code;
          // Code B with a cost the IRS never had: the right cost is in (e) and (g) is -0-.
          if (r.adjustment !== 0 || r.code.includes('B')) text8949[`${at}g`] = inDollars(r.adjustment);
          text8949[`${at}h`] = inDollars(r.gain);
          for (const key of ['proceeds', 'cost', 'adjustment', 'gain'] as const) total[key] += r[key];
        });
        for (const [column, amount] of [['d', total.proceeds], ['e', total.cost], ['g', total.adjustment], ['h', total.gain]] as const) {
          if (column !== 'g' || amount !== 0) text8949[`p${page}total${column}`] = inDollars(amount);
        }
      }
      forms.push({ id: 'f8949', title: 'Form 8949', lines: {}, text: text8949, checks: checks8949, pages });
    }
  }
  if (d.eic > 0 && eicChildren.length > 0) {
    const sei: Record<string, string> = { ...header };
    const seiChecks: string[] = [];
    // Three are enough for the largest credit, and all the form has room for.
    eicChildren.slice(0, 3).forEach((child, i) => {
      const n = i + 1;
      sei[`name${n}`] = full(child);
      sei[`ssn${n}`] = dashed(digitsOf(child.ssn));
      [...child.birthYear].forEach((digit, q) => { sei[`year${n}${q + 1}`] = digit; });
      sei[`rel${n}`] = child.relationship.trim();
      sei[`months${n}`] = String(Number(child.months));
      // Lines 4a and 4b are skipped for a child under 19.
      const age = year - Number(child.birthYear);
      if (age >= 19) {
        if (child.student && age < 24) seiChecks.push(`studentYes${n}`);
        else seiChecks.push(`studentNo${n}`, `disabledYes${n}`);
      }
    });
    forms.push({ id: 'f1040sei', title: 'Schedule EIC', lines: {}, text: sei, checks: seiChecks });
  }
  if (input.qualifyingChildren + input.otherDependents > 0 && d.childCreditAfterPhaseOut > 0) {
    const { perChild, refundablePerChild, otherDependent } = FEDERAL_YEARS[year].childTaxCredit;
    const s8: Record<string, number> = {
      '1': d.agi, '3': d.agi,
      '4': input.qualifyingChildren, '5': input.qualifyingChildren * perChild,
      '6': input.otherDependents, '7': input.otherDependents * otherDependent,
      '8': input.qualifyingChildren * perChild + input.otherDependents * otherDependent,
      '9': d.childCreditThreshold, '10': d.childCreditExcess, '11': d.childCreditReduction, '12': d.childCreditAfterPhaseOut,
      '13': d.tax, '14': d.nonrefundable,
    };
    const s8Text: Record<string, string> = { ...header };
    const s8Checks = ['line12Yes'];
    const unused = d.childCreditAfterPhaseOut - d.nonrefundable;
    if (unused > 0 && input.qualifyingChildren > 0) {
      const cap = input.qualifyingChildren * refundablePerChild;
      s8Text.childCount = String(input.qualifyingChildren);
      Object.assign(s8, { '16a': unused, '16b': cap, '17': Math.min(unused, cap), '18a': d.wages, '20': d.earnedPart, '27': d.refundable });
      if (d.wages > 2_500) { s8['19'] = d.wages - 2_500; s8Checks.push('line19Yes'); } else s8Checks.push('line19No');
      s8Checks.push(cap >= 5_100 ? 'line16bYes' : 'line16bNo');
      if (d.partIIB) {
        Object.assign(s8, { '21': d.partIIB.payroll, '23': d.partIIB.payroll, '24': d.partIIB.against, '25': d.partIIB.net, '26': d.partIIB.larger });
      }
    }
    forms.push({ id: 'f1040s8', title: 'Schedule 8812', lines: s8, text: s8Text, checks: s8Checks });
  }
  if (d.additionalMedicare > 0 || d.additionalMedicareWithheld > 0) {
    forms.push({
      id: 'f8959', title: 'Form 8959', text: header, checks: [],
      lines: {
        '1': d.medicareWages, '4': d.medicareWages, '5': d.additionalMedicareThreshold,
        '6': Math.max(0, d.medicareWages - d.additionalMedicareThreshold), '7': d.additionalMedicare,
        // The total: line 18 in 2025. The 2026 form moved it to line 12, which in
        // 2025 is self-employment income.
        [year >= 2026 ? '12' : '18']: d.additionalMedicare,
        '19': d.medicareWithheld, '20': d.medicareWages, '21': d.regularMedicare,
        '22': d.additionalMedicareWithheld, '24': d.additionalMedicareWithheld,
      },
    });
  }
  if (d.netInvestmentTax > 0) {
    const investment = d.interest + d.dividends + d.capitalGains; // A loss counts here.
    const f8960: Record<string, number> = {
      '8': investment, '12': investment, '13': d.agi, '14': d.netInvestmentThreshold, '15': d.overInvestmentThreshold,
      '16': Math.min(investment, d.overInvestmentThreshold), '17': d.netInvestmentTax,
    };
    if (d.interest > 0) f8960['1'] = d.interest;
    if (d.dividends > 0) f8960['2'] = d.dividends;
    if (d.capitalGains !== 0) Object.assign(f8960, { '5a': d.capitalGains, '5d': d.capitalGains });
    forms.push({ id: 'f8960', title: 'Form 8960', text: header, checks: [], lines: f8960 });
  }
  const attach: string[] = [];
  const statements = [...new Set(listedSales.filter(r => r.sale.kind === 'total').map(r => r.sale.description.trim()))];
  if (statements.length > 0) attach.push(`Behind Form 8949, attach the pages of your 1099-B from ${statements.join(' and ')} that list each sale in the totals. Form 8949 refers to them.`);
  if (listedSales.some(r => r.sale.acquired === 'INHERITED')) attach.push('Attach a short note saying how you worked out the cost of the inherited shares (usually their value on the date of death).');
  if (d.carryover.short + d.carryover.long > 0) {
    const left = [['short-term', d.carryover.short], ['long-term', d.carryover.long]] as const;
    const unused = left.filter(([, amount]) => amount > 0).map(([term, amount]) => `$${amount.toLocaleString('en-US')} ${term}`);
    attach.push(`Keep this for your ${year + 1} return: unused losses of ${unused.join(' and ')} carry over. You do not mail it.`);
  }
  return { ok: true, year, forms, refundOrOwed: estimate.refundOrOwed, attach };
}
