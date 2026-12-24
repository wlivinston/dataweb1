const fieldCrypto = require('../security/fieldCrypto');
const { ApiError } = require('../common/apiError');
const repository = require('./taxDocuments.repository');
const BOXES_1099 = require('./form1099Boxes');

/**
 * Saving W-2s and 1099s to a user's account.
 *
 * - The whole document is encrypted before it is stored, and refused when
 *   encryption is not configured (never stored in the clear).
 * - Only the box amounts (1-7, and box 12 codes TP and TT), the employer's
 *   name and number, and whose W-2 it is are accepted. Anything else - a Social Security number above all - is refused
 *   rather than quietly stored: the estimate does not need it, so we hold none.
 * - From a 1099: the payer's name, the boxes the estimate uses, and which of
 *   the others hold something. Never the account number or either tax number.
 * - Saving and reading need two-factor sign-in (checked in the route).
 */

const BOXES = ['wages', 'federalWithheld', 'socialSecurityWages', 'socialSecurityWithheld', 'medicareWages', 'medicareWithheld'];
/** Boxes most W-2s do not have; stored only when they do. */
const OPTIONAL_BOXES = ['socialSecurityTips', 'codeTP', 'codeTT'];
const ALLOWED = new Set([...BOXES, ...OPTIONAL_BOXES, 'ein', 'employer', 'owner']);
const MAX_DOCUMENTS = 50;
const MAX_AMOUNT = 1_000_000_000;

/** An employer number is 12-3456789. A Social Security number, 123-45-6789, never fits. */
const EIN = /^\d{2}-\d{7}$/;

const invalid = (message) => new ApiError(400, 'VALIDATION_ERROR', message);

function validateW2(w2) {
  if (!w2 || typeof w2 !== 'object' || Array.isArray(w2)) throw invalid('A W-2 is required.');
  const unknown = Object.keys(w2).filter(key => !ALLOWED.has(key));
  if (unknown.length > 0) {
    throw invalid(`Only the W-2 box amounts, employer and owner can be saved; not: ${unknown.join(', ')}.`);
  }
  const clean = {};
  for (const box of [...BOXES, ...OPTIONAL_BOXES]) {
    const value = w2[box];
    if (value === undefined || value === null || value === '') {
      if (BOXES.includes(box)) clean[box] = 0;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_AMOUNT) {
      throw invalid(`${box} must be an amount between 0 and ${MAX_AMOUNT.toLocaleString('en-US')}.`);
    }
    // Whole cents, so a saved W-2 reads back to exactly what was entered.
    clean[box] = Math.round(value * 100) / 100;
  }
  if (w2.ein !== undefined && w2.ein !== null && w2.ein !== '') {
    // The value is not repeated: it may be a number we must not keep.
    if (typeof w2.ein !== 'string' || !EIN.test(w2.ein)) throw invalid('ein must be an employer identification number such as 12-3456789.');
    clean.ein = w2.ein;
  }
  if (w2.employer !== undefined && w2.employer !== null) {
    if (typeof w2.employer !== 'string' || w2.employer.length > 200) throw invalid('employer must be text of at most 200 characters.');
    clean.employer = w2.employer.trim() || null;
  } else {
    clean.employer = null;
  }
  const owner = w2.owner ?? 'taxpayer';
  if (owner !== 'taxpayer' && owner !== 'spouse') throw invalid('owner must be "taxpayer" or "spouse".');
  clean.owner = owner;
  return clean;
}

/** A Social Security or other tax number written into a name. */
const TAX_NUMBER = /\d{3}-?\d{2}-?\d{4}|\d{2}-\d{7}/;

const amountOf = (value, name) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_AMOUNT) {
    throw invalid(`${name} must be an amount between 0 and ${MAX_AMOUNT.toLocaleString('en-US')}.`);
  }
  return Math.round(value * 100) / 100;
};

const plainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (object, allowed, what) => {
  const unknown = Object.keys(object).filter(key => !allowed.includes(key));
  if (unknown.length > 0) throw invalid(`Only ${what} can be saved; not: ${unknown.join(', ')}.`);
};

function validate1099(form) {
  if (!plainObject(form)) throw invalid('A 1099 is required.');
  onlyKeys(form, ['kind', 'payer', 'boxes', 'others'], 'the kind of 1099, payer and box amounts');
  if (form.kind !== 'interest' && form.kind !== 'dividends') throw invalid('kind must be "interest" or "dividends".');
  const known = BOXES_1099[form.kind];

  const boxes = form.boxes ?? {};
  if (!plainObject(boxes)) throw invalid('boxes must be the amounts by box.');
  onlyKeys(boxes, known.amounts, `the boxes ${known.amounts.join(', ')}`);

  const others = form.others ?? [];
  if (!Array.isArray(others) || others.length > known.others.length) throw invalid('others must list the other boxes with something in them.');
  const seen = new Set();
  const cleanOthers = others.map((other) => {
    if (!plainObject(other)) throw invalid('others must list the other boxes with something in them.');
    onlyKeys(other, ['box', 'value'], 'a box and its value');
    if (!known.others.includes(other.box) || seen.has(other.box)) throw invalid('others has a box that this form does not have, or has it twice.');
    seen.add(other.box);
    // null: there is something in the box, but it could not be read. Kept, because it still matters.
    if (other.value === undefined) throw invalid('Each of the others needs a value, or null when it could not be read.');
    return { box: other.box, value: other.value === null ? null : amountOf(other.value, `box ${other.box}`) };
  });

  const payer = form.payer ?? '';
  if (typeof payer !== 'string' || payer.length > 200) throw invalid('payer must be text of at most 200 characters.');
  // The value is not repeated: it may be a number we must not keep.
  if (TAX_NUMBER.test(payer)) throw invalid('The payer looks like it has a tax or account number in it. Enter only the name.');

  return {
    kind: form.kind,
    payer: payer.trim(),
    boxes: Object.fromEntries(known.amounts.map(key => [key, amountOf(boxes[key] ?? 0, key)])),
    others: cleanOthers,
  };
}

function validateYear(taxYear) {
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) throw invalid('taxYear must be a year such as 2025.');
  return taxYear;
}

const assertOwner = (ownerId) => {
  if (!ownerId) throw ApiError.unauthorized('Sign in to save tax documents.');
  return ownerId;
};

/** The field a document of each kind is returned under. */
const FIELD = { w2: 'w2', 1099: 'form' };

const decrypted = (doc) => ({
  id: doc.id,
  kind: doc.kind,
  taxYear: doc.taxYear,
  createdAt: doc.createdAt,
  [FIELD[doc.kind]]: fieldCrypto.decryptValue(doc.payload),
});

async function save({ ownerId, taxYear, kind, clean }) {
  if (!fieldCrypto.isConfigured()) {
    const problems = fieldCrypto.configurationProblems();
    throw new ApiError(
      503,
      'ENCRYPTION_UNAVAILABLE',
      'Tax documents are only stored encrypted, and encryption is not configured on the server.' +
        (problems.length > 0 ? ` (${problems.join('; ')})` : '')
    );
  }
  if ((await repository.countForOwner(ownerId)) >= MAX_DOCUMENTS) {
    throw new ApiError(409, 'LIMIT_REACHED', `You can keep up to ${MAX_DOCUMENTS} tax documents. Delete one to save another.`);
  }
  const payload = fieldCrypto.encryptValue(clean);
  if (!fieldCrypto.isEncrypted(payload)) {
    throw new ApiError(500, 'ENCRYPTION_FAILED', 'The document could not be encrypted, so it was not saved.');
  }
  return decrypted(await repository.create({ ownerId, kind, taxYear, payload }));
}

const saveW2 = async ({ ownerId, taxYear, w2 }) =>
  save({ ownerId: assertOwner(ownerId), taxYear: validateYear(taxYear), kind: 'w2', clean: validateW2(w2) });

const save1099 = async ({ ownerId, taxYear, form }) =>
  save({ ownerId: assertOwner(ownerId), taxYear: validateYear(taxYear), kind: '1099', clean: validate1099(form) });

const list = async (ownerId, kind) => (await repository.listForOwner(assertOwner(ownerId), kind)).map(decrypted);
const listW2s = (ownerId) => list(ownerId, 'w2');
const list1099s = (ownerId) => list(ownerId, '1099');

async function deleteDocument({ ownerId, id, kind }) {
  const removed = await repository.remove(String(id || ''), assertOwner(ownerId), kind);
  if (!removed) throw ApiError.notFound('Tax document not found');
}

module.exports = { saveW2, listW2s, save1099, list1099s, deleteDocument, validateW2, validate1099, MAX_DOCUMENTS };
