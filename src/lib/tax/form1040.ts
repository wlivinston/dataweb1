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

export type FormId = 'f1040' | 'f1040s1a' | 'f1040s2' | 'f1040s3' | 'f1040sei' | 'f1040s8' | 'f8959';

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
  confirmations: { onlyW2Income: boolean; spouseNotItemizing: boolean };
}

export const emptyPerson = (): PersonDetails => ({ firstName: '', lastName: '', ssn: '', occupation: '' });
export const emptyFilingDetails = (): FilingDetails => ({
  you: emptyPerson(), spouse: emptyPerson(), street: '', apt: '', city: '', state: '', zip: '', phone: '', mainHomeInUs: false,
  dependents: [], qualifyingPersonName: '', digitalAssets: '', workAuthorised: { you: '', spouse: '' },
  directDeposit: { routing: '', account: '', type: '' },
  eicDeniedBefore: '', marriedLivingApart: false,
  confirmations: { onlyW2Income: false, spouseNotItemizing: false },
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

/**
 * Whether a dependent meets the credit's age test. The "younger than you"
 * part and the relationship are asked on the page.
 */
export const meetsEicAge = (person: DependentDetails, taxYear: number): boolean => {
  const age = taxYear - Number(person.birthYear);
  return person.disabled || age < 19 || (person.student && age < 24);
};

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
  if (separate && !details.confirmations.spouseNotItemizing) {
    problems.push('Confirm that your spouse is not itemizing deductions; if they are, you cannot take the standard deduction.');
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
  const otherPayments = d.eic + d.refundable + d.excessSocialSecurity;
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
  return { ok: true, year, forms, refundOrOwed: estimate.refundOrOwed };
}
