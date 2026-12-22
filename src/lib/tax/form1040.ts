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
import formFields from './formFields.json';

export type FormId = 'f1040' | 'f1040s1a' | 'f1040s2' | 'f1040s3' | 'f1040s8' | 'f8959';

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
}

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
  confirmations: { onlyW2Income: boolean; eicChecked: boolean; spouseNotItemizing: boolean };
}

export const emptyPerson = (): PersonDetails => ({ firstName: '', lastName: '', ssn: '', occupation: '' });
export const emptyFilingDetails = (): FilingDetails => ({
  you: emptyPerson(), spouse: emptyPerson(), street: '', apt: '', city: '', state: '', zip: '', phone: '', mainHomeInUs: false,
  dependents: [], qualifyingPersonName: '', digitalAssets: '', workAuthorised: { you: '', spouse: '' },
  directDeposit: { routing: '', account: '', type: '' },
  confirmations: { onlyW2Income: false, eicChecked: false, spouseNotItemizing: false },
});

export interface FilledForm {
  id: FormId;
  title: string;
  /** Printed line number -> amount in whole dollars. */
  lines: Record<string, number>;
  text: Record<string, string>;
  checks: string[];
}

export type BuiltReturn =
  | { ok: true; year: number; forms: FilledForm[]; refundOrOwed: number }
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

const MAX_DEPENDENTS = 4;

export function buildReturn(input: TaxInput, details: FilingDetails): BuiltReturn {
  const problems: string[] = [];
  const estimate = estimateFederalTax({ ...input, wholeDollars: true });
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
  if (!details.confirmations.onlyW2Income) problems.push('Confirm that these W-2s are all your income and that you take the standard deduction.');
  if (d.mayQualifyForEic && !separate && !details.confirmations.eicChecked) {
    problems.push('At this income you may be owed the earned income credit. Check first (irs.gov/eitc) and confirm.');
  }
  if (separate && !details.confirmations.spouseNotItemizing) {
    problems.push('Confirm that your spouse is not itemizing deductions; if they are, you cannot take the standard deduction.');
  }

  // --- Situations the forms need more for ------------------------------------
  if (d.needsPartIIB) {
    problems.push('With three or more children at this income, Schedule 8812 Part II-B has to be worked, together with the earned income credit. Not supported yet.');
  }
  if (d.refundable > 0 && year >= 2026) {
    problems.push('For 2026 the refundable child tax credit needs the new Schedule 3-A, which the IRS has not published in final form.');
  }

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
  if (![...everything, details.street, details.apt, details.city, details.qualifyingPersonName].every(printable)) {
    problems.push('Some text uses letters the IRS form cannot print. Use the spelling on the Social Security card.');
  }
  if (problems.length > 0) return { ok: false, problems };

  // --- Form 1040 ----------------------------------------------------------
  const forms: FilledForm[] = [];
  const ssn = digitsOf(details.you.ssn);
  const full = (p: { firstName: string; lastName: string }) => `${p.firstName.trim()} ${p.lastName.trim()}`;
  const header = { name: joint ? `${full(details.you)} & ${full(details.spouse)}` : full(details.you), ssn: dashed(ssn) };

  const taxAfterCredits = d.tax - d.nonrefundable;
  const withheldTotal = d.withheld + d.additionalMedicareWithheld;
  const otherPayments = d.refundable + d.excessSocialSecurity;
  const deductions = d.standardDeduction + d.seniorTotal;
  const balance = d.totalPayments - d.totalTax;

  const lines: Record<string, number> = {
    '1a': d.wages, '1z': d.wages, '9': d.wages, '11a': d.wages, '11b': d.wages,
    '12e': d.standardDeduction, '14': deductions, '15': d.taxable, '16': d.tax, '18': d.tax, '22': taxAfterCredits,
    '25a': d.withheld, '25d': withheldTotal, '33': d.totalPayments,
    ...(year >= 2026 ? { '24a': d.totalTax, '24c': d.totalTax } : { '24': d.totalTax }),
  };
  if (d.seniorTotal > 0) lines[year >= 2026 ? '13a' : '13b'] = d.seniorTotal;
  if (d.nonrefundable > 0) { lines['19'] = d.nonrefundable; lines['21'] = d.nonrefundable; }
  if (d.additionalMedicare > 0) lines['23'] = d.additionalMedicare;
  if (d.additionalMedicareWithheld > 0) lines['25c'] = d.additionalMedicareWithheld;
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
    checks.push(person.kind === 'child' ? `depChild${n}` : `depOther${n}`);
  });
  if (wantsDeposit) {
    text.routing = deposit.routing.trim();
    text.account = deposit.account.trim();
    checks.push(deposit.type);
  }
  forms.push({ id: 'f1040', title: `Form 1040 (${year})`, lines, text, checks });

  // --- Schedules, in the IRS attachment order -------------------------------
  if (d.seniorTotal > 0) {
    const over = Math.max(0, d.wages - d.seniorStart);
    const you = input.taxpayer.age65OrOlder ? d.seniorEach : 0;
    const spouse = joint && input.spouse?.age65OrOlder ? d.seniorEach : 0;
    const part = [d.wages, d.seniorStart, over, d.seniorReduction, d.seniorEach, you, spouse, d.seniorTotal, d.seniorTotal];
    const numbers = year >= 2026
      ? ['37', '38', '39', '40', '41', '42a', '42b', '43', '44']
      : ['31', '32', '33', '34', '35', '36a', '36b', '37', '38'];
    const s1a: Record<string, number> = { '1': d.wages, '3': d.wages };
    numbers.forEach((line, i) => { if (part[i] > 0) s1a[line] = part[i]; });
    forms.push({ id: 'f1040s1a', title: 'Schedule 1-A', lines: s1a, text: header, checks: [] });
  }
  if (d.additionalMedicare > 0) {
    const amount = d.additionalMedicare;
    forms.push({
      id: 'f1040s2', title: 'Schedule 2', text: header, checks: [],
      lines: year >= 2026 ? { '17b': amount, '17d': amount, '20': amount, '21': amount } : { '11': amount, '21': amount },
    });
  }
  if (d.excessSocialSecurity > 0) {
    forms.push({ id: 'f1040s3', title: 'Schedule 3', text: header, checks: [], lines: { '11': d.excessSocialSecurity, '15': d.excessSocialSecurity } });
  }
  if (input.qualifyingChildren + input.otherDependents > 0 && d.childCreditAfterPhaseOut > 0) {
    const { perChild, refundablePerChild, otherDependent } = FEDERAL_YEARS[year].childTaxCredit;
    const s8: Record<string, number> = {
      '1': d.wages, '3': d.wages,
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
  return { ok: true, year, forms, refundOrOwed: estimate.refundOrOwed };
}
