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
 * Saved tax documents (W-2s and 1099s), the most sensitive thing in this
 * product, so on top of sign-in every route needs TWO-FACTOR sign-in: a session that has
 * entered an authenticator code (aal2). A user who has not turned two-factor
 * on is told to, rather than being let in on a password alone.
 */
router.use(authenticateToken);
const VERB = { GET: 'list', POST: 'save', DELETE: 'delete' };
const targetType = 'tax_document';
router.use(async (req, res, next) => {
  if (req.user && req.user.aal === 'aal2') return next();
  const [, documents] = req.path.match(/^\/(w2|1099)s(?:\/|$)/) || [];
  if (documents && VERB[req.method]) {
    await audit.record({ req, action: `tax.${documents}.${VERB[req.method]}`, targetType, outcome: 'denied', details: { reason: 'two_factor_required' } });
  }
  return sendError(res, ApiError.forbidden(
    'Turn on two-factor sign-in (the shield button in the top bar) to save or open tax documents.',
    null,
    'TWO_FACTOR_REQUIRED'
  ));
});

const ownerOf = (req) => (req.user && req.user.id) || '';

/** List, save and delete for one kind of document. `field` is its name in a request. */
function documentRoutes({ path, kind, field, list, save }) {
  router.get(path, async (req, res) => {
    const action = `tax.${kind}.list`;
    try {
      const documents = await list(ownerOf(req));
      await audit.record({ req, action, targetType, details: { count: documents.length } });
      return sendSuccess(res, { data: documents, meta: { count: documents.length } });
    } catch (error) {
      await audit.record({ req, action, targetType, outcome: audit.outcomeForError(error) });
      return sendError(res, error);
    }
  });

  router.post(path, [body('taxYear').isInt({ min: 2000, max: 2100 }).toInt(), body(field).isObject()], async (req, res) => {
    const action = `tax.${kind}.save`;
    try {
      assertValidRequest(req);
      const saved = await save({ ownerId: ownerOf(req), taxYear: req.body.taxYear, [field]: req.body[field] });
      // The year only: never the amounts, the employer or the payer.
      await audit.record({ req, action, targetType, targetId: saved.id, details: { taxYear: saved.taxYear } });
      return sendSuccess(res, { status: 201, data: saved });
    } catch (error) {
      await audit.record({ req, action, targetType, outcome: audit.outcomeForError(error) });
      return sendError(res, error);
    }
  });

  router.delete(`${path}/:id`, [param('id').isString().trim().notEmpty()], async (req, res) => {
    const action = `tax.${kind}.delete`;
    try {
      assertValidRequest(req);
      await taxDocuments.deleteDocument({ ownerId: ownerOf(req), id: req.params.id, kind });
      await audit.record({ req, action, targetType, targetId: req.params.id });
      return sendSuccess(res, { data: { deleted: true } });
    } catch (error) {
      await audit.record({ req, action, targetType, targetId: req.params.id, outcome: audit.outcomeForError(error) });
      return sendError(res, error);
    }
  });
}

documentRoutes({ path: '/w2s', kind: 'w2', field: 'w2', list: taxDocuments.listW2s, save: taxDocuments.saveW2 });
documentRoutes({ path: '/1099s', kind: '1099', field: 'form', list: taxDocuments.list1099s, save: taxDocuments.save1099 });

module.exports = router;
