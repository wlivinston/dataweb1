const express = require('express');
const { body, param } = require('express-validator');
const taxDocuments = require('../../../modules/tax/taxDocuments.service');
const { assertValidRequest } = require('../../../modules/common/validation');
const { sendSuccess, sendError } = require('../../../modules/common/apiResponse');
const { ApiError } = require('../../../modules/common/apiError');
const { authenticateToken } = require('../../../middleware/auth');
const audit = require('../../../modules/audit/audit.service');

const router = express.Router();

/**
 * Saved tax documents. A W-2 is the most sensitive thing in this product, so
 * on top of sign-in every route needs TWO-FACTOR sign-in: a session that has
 * entered an authenticator code (aal2). A user who has not turned two-factor
 * on is told to, rather than being let in on a password alone.
 */
router.use(authenticateToken);
const ACTION_FOR = { GET: 'tax.w2.list', POST: 'tax.w2.save', DELETE: 'tax.w2.delete' };
router.use(async (req, res, next) => {
  if (req.user && req.user.aal === 'aal2') return next();
  if (ACTION_FOR[req.method]) {
    await audit.record({ req, action: ACTION_FOR[req.method], targetType: 'tax_document', outcome: 'denied', details: { reason: 'two_factor_required' } });
  }
  return sendError(res, ApiError.forbidden(
    'Turn on two-factor sign-in (the shield button in the top bar) to save or open tax documents.',
    null,
    'TWO_FACTOR_REQUIRED'
  ));
});

const ownerOf = (req) => (req.user && req.user.id) || '';

router.get('/w2s', async (req, res) => {
  try {
    const documents = await taxDocuments.listW2s(ownerOf(req));
    await audit.record({ req, action: 'tax.w2.list', targetType: 'tax_document', details: { count: documents.length } });
    return sendSuccess(res, { data: documents, meta: { count: documents.length } });
  } catch (error) {
    await audit.record({ req, action: 'tax.w2.list', targetType: 'tax_document', outcome: audit.outcomeForError(error) });
    return sendError(res, error);
  }
});

router.post('/w2s', [body('taxYear').isInt({ min: 2000, max: 2100 }).toInt(), body('w2').isObject()], async (req, res) => {
  try {
    assertValidRequest(req);
    const saved = await taxDocuments.saveW2({ ownerId: ownerOf(req), taxYear: req.body.taxYear, w2: req.body.w2 });
    // The year only: never the amounts or the employer.
    await audit.record({ req, action: 'tax.w2.save', targetType: 'tax_document', targetId: saved.id, details: { taxYear: saved.taxYear } });
    return sendSuccess(res, { status: 201, data: saved });
  } catch (error) {
    await audit.record({ req, action: 'tax.w2.save', targetType: 'tax_document', outcome: audit.outcomeForError(error) });
    return sendError(res, error);
  }
});

router.delete('/w2s/:id', [param('id').isString().trim().notEmpty()], async (req, res) => {
  try {
    assertValidRequest(req);
    await taxDocuments.deleteDocument({ ownerId: ownerOf(req), id: req.params.id });
    await audit.record({ req, action: 'tax.w2.delete', targetType: 'tax_document', targetId: req.params.id });
    return sendSuccess(res, { data: { deleted: true } });
  } catch (error) {
    await audit.record({ req, action: 'tax.w2.delete', targetType: 'tax_document', targetId: req.params.id, outcome: audit.outcomeForError(error) });
    return sendError(res, error);
  }
});

module.exports = router;
