const fieldCrypto = require('../security/fieldCrypto');
const { ApiError } = require('../common/apiError');
const repository = require('./taxDocuments.repository');

/**
 * Saving W-2s to a user's account.
 *
 * - The whole document is encrypted before it is stored, and refused when
 *   encryption is not configured (never stored in the clear).
 * - Only the box amounts (1-7, and box 12 codes TP and TT), the employer's
 *   name and number, and whose W-2 it is are accepted. Anything else - a Social Security number above all - is refused
 *   rather than quietly stored: the estimate does not need it, so we hold none.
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

function validateYear(taxYear) {
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) throw invalid('taxYear must be a year such as 2025.');
  return taxYear;
}

const assertOwner = (ownerId) => {
  if (!ownerId) throw ApiError.unauthorized('Sign in to save tax documents.');
  return ownerId;
};

const decrypted = (doc) => ({
  id: doc.id,
  kind: doc.kind,
  taxYear: doc.taxYear,
  createdAt: doc.createdAt,
  w2: fieldCrypto.decryptValue(doc.payload),
});

async function saveW2({ ownerId, taxYear, w2 }) {
  const owner = assertOwner(ownerId);
  const year = validateYear(taxYear);
  const clean = validateW2(w2);
  if (!fieldCrypto.isConfigured()) {
    const problems = fieldCrypto.configurationProblems();
    throw new ApiError(
      503,
      'ENCRYPTION_UNAVAILABLE',
      'Tax documents are only stored encrypted, and encryption is not configured on the server.' +
        (problems.length > 0 ? ` (${problems.join('; ')})` : '')
    );
  }
  if ((await repository.countForOwner(owner)) >= MAX_DOCUMENTS) {
    throw new ApiError(409, 'LIMIT_REACHED', `You can keep up to ${MAX_DOCUMENTS} tax documents. Delete one to save another.`);
  }
  const payload = fieldCrypto.encryptValue(clean);
  if (!fieldCrypto.isEncrypted(payload)) {
    throw new ApiError(500, 'ENCRYPTION_FAILED', 'The document could not be encrypted, so it was not saved.');
  }
  return decrypted(await repository.create({ ownerId: owner, kind: 'w2', taxYear: year, payload }));
}

async function listW2s(ownerId) {
  return (await repository.listForOwner(assertOwner(ownerId))).map(decrypted);
}

async function deleteDocument({ ownerId, id }) {
  const removed = await repository.remove(String(id || ''), assertOwner(ownerId));
  if (!removed) throw ApiError.notFound('Tax document not found');
}

module.exports = { saveW2, listW2s, deleteDocument, validateW2, MAX_DOCUMENTS };
