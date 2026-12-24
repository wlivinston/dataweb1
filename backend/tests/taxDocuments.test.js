const crypto = require('node:crypto');

process.env.DATASET_STORAGE_MODE = 'memory';
process.env.FIELD_ENCRYPTION_KEYS = `a:${crypto.randomBytes(32).toString('base64')}`;
process.env.FIELD_ENCRYPTION_ACTIVE_KEY_ID = 'a';

// A signed-in user, and whether the session has entered its two-factor code.
jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    const id = req.headers['x-test-user'];
    if (!id) return res.status(401).json({ success: false });
    req.user = { id, aal: req.headers['x-test-aal'] || 'aal1' };
    return next();
  },
}));

const express = require('express');
const request = require('supertest');
const repository = require('../modules/tax/taxDocuments.repository');
const service = require('../modules/tax/taxDocuments.service');
const audit = require('../modules/audit/audit.service');

/**
 * Saved W-2s: stored only encrypted, only the fields the estimate uses, only
 * for the owner, and only with two-factor sign-in.
 */

const app = express();
app.use(express.json());
app.use('/api/v1/tax', require('../api/v1/routes/tax'));

const as = (user, aal = 'aal2') => ({
  get: (path) => request(app).get(path).set('x-test-user', user).set('x-test-aal', aal),
  post: (path, body) => request(app).post(path).set('x-test-user', user).set('x-test-aal', aal).send(body),
  delete: (path) => request(app).delete(path).set('x-test-user', user).set('x-test-aal', aal),
});

const W2 = {
  wages: 60000,
  federalWithheld: 6000,
  socialSecurityWages: 61500,
  socialSecurityWithheld: 3813,
  medicareWages: 61500,
  medicareWithheld: 891.75,
  employer: 'Acme Hardware Inc',
  owner: 'taxpayer',
};

let recorded;
beforeEach(() => {
  repository.__reset();
  recorded = jest.spyOn(audit, 'record');
});
afterEach(() => jest.restoreAllMocks());

describe('two-factor sign-in is required', () => {
  test.each([
    ['list', (u) => u.get('/api/v1/tax/w2s'), 'tax.w2.list'],
    ['save', (u) => u.post('/api/v1/tax/w2s', { taxYear: 2025, w2: W2 }), 'tax.w2.save'],
    ['delete', (u) => u.delete('/api/v1/tax/w2s/anything'), 'tax.w2.delete'],
    ['list 1099s', (u) => u.get('/api/v1/tax/1099s'), 'tax.1099.list'],
    ['save a 1099', (u) => u.post('/api/v1/tax/1099s', { taxYear: 2025, form: { kind: 'interest' } }), 'tax.1099.save'],
    ['delete a 1099', (u) => u.delete('/api/v1/tax/1099s/anything'), 'tax.1099.delete'],
  ])('%s with a password-only session is refused, and the refusal is audited', async (_, call, action) => {
    const res = await call(as('alice', 'aal1'));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ action, outcome: 'denied' }));
    expect(await repository.__rawRows()).toHaveLength(0);
  });

  test('not signed in at all is a 401', async () => {
    expect((await request(app).get('/api/v1/tax/w2s')).status).toBe(401);
  });
});

describe('saving a W-2', () => {
  test('is stored only encrypted, and reads back exactly', async () => {
    const saved = await as('alice').post('/api/v1/tax/w2s', { taxYear: 2025, w2: W2 });
    expect(saved.status).toBe(201);
    expect(saved.body.data).toMatchObject({ taxYear: 2025, kind: 'w2', w2: W2 });

    const [raw] = await repository.__rawRows();
    expect(raw.payload.startsWith('enc:v1:a:')).toBe(true);
    const stored = JSON.stringify(raw);
    for (const secret of ['Acme', '60000', '891.75', '3813']) expect(stored).not.toContain(secret);

    const listed = await as('alice').get('/api/v1/tax/w2s');
    expect(listed.body.data).toEqual([expect.objectContaining({ id: saved.body.data.id, taxYear: 2025, w2: W2 })]);
  });

  test('missing boxes are saved as 0 and amounts kept to the cent', async () => {
    const saved = await as('alice').post('/api/v1/tax/w2s', { taxYear: 2026, w2: { wages: 1234.567 } });
    expect(saved.body.data.w2).toEqual({
      wages: 1234.57, federalWithheld: 0, socialSecurityWages: 0, socialSecurityWithheld: 0,
      medicareWages: 0, medicareWithheld: 0, employer: null, owner: 'taxpayer',
    });
  });

  test('tips, overtime and the employer number are kept when the W-2 has them, encrypted', async () => {
    const w2 = { ...W2, socialSecurityTips: 9000.5, codeTP: 8500, codeTT: 700, ein: '52-1234567' };
    const saved = await as('alice').post('/api/v1/tax/w2s', { taxYear: 2026, w2 });
    expect(saved.status).toBe(201);
    expect(saved.body.data.w2).toEqual(w2);
    const stored = JSON.stringify(await repository.__rawRows());
    const events = JSON.stringify(recorded.mock.calls.map(([event]) => ({ ...event, req: undefined })));
    for (const secret of ['1234567', '9000.5', '8500']) {
      expect(stored).not.toContain(secret);
      expect(events).not.toContain(secret);
    }
  });

  test('a Social Security number sent as the employer number is refused, and not repeated', async () => {
    for (const ein of ['123-45-6789', '123456789', 521234567]) {
      const res = await as('alice').post('/api/v1/tax/w2s', { taxYear: 2026, w2: { ...W2, ein } });
      expect([res.status, res.body.error.message.includes(String(ein))]).toEqual([400, false]);
    }
    expect(await repository.__rawRows()).toHaveLength(0);
  });

  test.each([
    ['negative tips', { ...W2, socialSecurityTips: -1 }, 'socialSecurityTips must be'],
    ['overtime as text', { ...W2, codeTT: '700' }, 'codeTT must be'],
    ['a Social Security number', { ...W2, ssn: '111-22-3333' }, 'not: ssn'],
    ['any other field', { ...W2, notes: 'x' }, 'not: notes'],
    ['a negative amount', { ...W2, wages: -1 }, 'wages must be'],
    ['an amount as text', { ...W2, wages: '60000' }, 'wages must be'],
    ['an unknown owner', { ...W2, owner: 'child' }, 'owner must be'],
  ])('%s is refused and nothing is stored', async (_, w2, message) => {
    const res = await as('alice').post('/api/v1/tax/w2s', { taxYear: 2025, w2 });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain(message);
    expect(await repository.__rawRows()).toHaveLength(0);
  });

  test('the audit trail records the year, never the amounts or employer', async () => {
    await as('alice').post('/api/v1/tax/w2s', { taxYear: 2025, w2: W2 });
    const events = JSON.stringify(recorded.mock.calls.map(([event]) => ({ ...event, req: undefined })));
    expect(events).toContain('"taxYear":2025');
    for (const secret of ['Acme', '60000', '6000', '891.75']) expect(events).not.toContain(secret);
  });

  test(`a user can keep at most ${service.MAX_DOCUMENTS}`, async () => {
    for (let i = 0; i < service.MAX_DOCUMENTS; i++) {
      await service.saveW2({ ownerId: 'alice', taxYear: 2025, w2: { wages: i } });
    }
    const res = await as('alice').post('/api/v1/tax/w2s', { taxYear: 2025, w2: W2 });
    expect(res.status).toBe(409);
  });
});

describe('saving a 1099', () => {
  const FORM = {
    kind: 'dividends',
    payer: 'Bay Street Brokerage LLC',
    boxes: { ordinary: 37454.28, qualified: 26450.37, capitalGain: 0, federalWithheld: 155.39, exemptInterest: 749.68 },
    others: [{ box: '2b', value: 65.99 }, { box: '2d', value: null }],
  };
  const save = (form, user = 'alice') => as(user).post('/api/v1/tax/1099s', { taxYear: 2025, form });

  test('is stored only encrypted, kind and other boxes included, and reads back exactly', async () => {
    const saved = await save(FORM);
    expect(saved.status).toBe(201);
    expect(saved.body.data).toMatchObject({ taxYear: 2025, kind: '1099', form: FORM });

    const [raw] = await repository.__rawRows();
    expect(raw.payload.startsWith('enc:v1:a:')).toBe(true);
    const events = JSON.stringify(recorded.mock.calls.map(([event]) => ({ ...event, req: undefined })));
    expect(events).toContain('"action":"tax.1099.save"');
    for (const secret of ['Bay Street', '37454.28', '155.39', '65.99', 'dividends']) {
      expect(JSON.stringify(raw)).not.toContain(secret);
      expect(events).not.toContain(secret);
    }

    const listed = await as('alice').get('/api/v1/tax/1099s');
    expect(listed.body.data).toEqual([expect.objectContaining({ id: saved.body.data.id, form: FORM })]);
  });

  test('empty boxes are 0, and amounts are kept to the cent', async () => {
    const saved = await save({ kind: 'interest', boxes: { interest: 12.345 } });
    expect(saved.body.data.form).toEqual({
      kind: 'interest', payer: '', boxes: { interest: 12.35, treasury: 0, federalWithheld: 0, taxExempt: 0 }, others: [],
    });
  });

  test.each([
    ['an unknown kind', { ...FORM, kind: 'sales' }, 'kind must be'],
    ['any other field', { ...FORM, account: '12345' }, 'not: account'],
    ['a box of the other form', { ...FORM, boxes: { interest: 5 } }, 'not: interest'],
    ['a negative amount', { ...FORM, boxes: { ordinary: -5 } }, 'ordinary must be'],
    ['an amount as text', { ...FORM, boxes: { ordinary: '5' } }, 'ordinary must be'],
    ['another box this form does not have', { ...FORM, others: [{ box: '11', value: 5 }] }, 'does not have'],
    ['another box twice', { ...FORM, others: [{ box: '3', value: 5 }, { box: '3', value: 6 }] }, 'twice'],
    ['another box with no value', { ...FORM, others: [{ box: '3' }] }, 'needs a value'],
    ['a note on another box', { ...FORM, others: [{ box: '3', value: 5, note: 'x' }] }, 'not: note'],
  ])('%s is refused and nothing is stored', async (_, form, message) => {
    const res = await save(form);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.error)).toContain(message);
    expect(await repository.__rawRows()).toHaveLength(0);
  });

  test('a tax number in the payer is refused, and not repeated', async () => {
    for (const number of ['123-45-6789', '123456789', '12-3456789']) {
      const res = await save({ ...FORM, payer: `Bay Street ${number}` });
      expect([res.status, JSON.stringify(res.body).includes(number)]).toEqual([400, false]);
    }
    expect(await repository.__rawRows()).toHaveLength(0);
  });

  test('W-2s and 1099s are listed and deleted apart, each only by its owner', async () => {
    const form = (await save(FORM)).body.data;
    const w2 = (await as('alice').post('/api/v1/tax/w2s', { taxYear: 2025, w2: W2 })).body.data;
    expect((await as('alice').get('/api/v1/tax/w2s')).body.data.map(d => d.id)).toEqual([w2.id]);
    expect((await as('alice').get('/api/v1/tax/1099s')).body.data.map(d => d.id)).toEqual([form.id]);
    expect((await as('bob').get('/api/v1/tax/1099s')).body.data).toEqual([]);

    expect((await as('alice').delete(`/api/v1/tax/w2s/${form.id}`)).status).toBe(404);
    expect((await as('bob').delete(`/api/v1/tax/1099s/${form.id}`)).status).toBe(404);
    expect(await repository.__rawRows()).toHaveLength(2);
    expect((await as('alice').delete(`/api/v1/tax/1099s/${form.id}`)).status).toBe(200);
    expect((await as('alice').get('/api/v1/tax/1099s')).body.data).toEqual([]);
  });

  test('the limit counts both kinds together', async () => {
    for (let i = 0; i < service.MAX_DOCUMENTS; i++) await service.saveW2({ ownerId: 'alice', taxYear: 2025, w2: { wages: i } });
    expect((await save(FORM)).status).toBe(409);
  });
});

describe('only the owner', () => {
  test('sees and deletes their documents', async () => {
    const mine = (await as('alice').post('/api/v1/tax/w2s', { taxYear: 2025, w2: W2 })).body.data;
    await as('bob').post('/api/v1/tax/w2s', { taxYear: 2025, w2: { ...W2, employer: 'Bob Co' } });

    const bobs = (await as('bob').get('/api/v1/tax/w2s')).body.data;
    expect(bobs.map(d => d.w2.employer)).toEqual(['Bob Co']);

    expect((await as('bob').delete(`/api/v1/tax/w2s/${mine.id}`)).status).toBe(404);
    expect((await as('alice').get('/api/v1/tax/w2s')).body.data).toHaveLength(1);

    expect((await as('alice').delete(`/api/v1/tax/w2s/${mine.id}`)).status).toBe(200);
    expect((await as('alice').get('/api/v1/tax/w2s')).body.data).toHaveLength(0);
    expect((await as('alice').delete(`/api/v1/tax/w2s/${mine.id}`)).status).toBe(404);
  });
});

describe('fails closed', () => {
  test('with no encryption key, a W-2 is refused rather than stored in the clear', async () => {
    const saved = [process.env.FIELD_ENCRYPTION_KEYS, process.env.FIELD_ENCRYPTION_ACTIVE_KEY_ID];
    delete process.env.FIELD_ENCRYPTION_KEYS;
    delete process.env.FIELD_ENCRYPTION_ACTIVE_KEY_ID;
    try {
      await jest.isolateModulesAsync(async () => {
        const unkeyed = require('../modules/tax/taxDocuments.service');
        const unkeyedRepo = require('../modules/tax/taxDocuments.repository');
        await expect(unkeyed.saveW2({ ownerId: 'alice', taxYear: 2025, w2: W2 }))
          .rejects.toMatchObject({ statusCode: 503, code: 'ENCRYPTION_UNAVAILABLE' });
        await expect(unkeyed.save1099({ ownerId: 'alice', taxYear: 2025, form: { kind: 'interest', boxes: { interest: 5 } } }))
          .rejects.toMatchObject({ statusCode: 503, code: 'ENCRYPTION_UNAVAILABLE' });
        expect(await unkeyedRepo.__rawRows()).toHaveLength(0);
      });
    } finally {
      [process.env.FIELD_ENCRYPTION_KEYS, process.env.FIELD_ENCRYPTION_ACTIVE_KEY_ID] = saved;
    }
  });

  test('with a database that cannot be reached, nothing is reported as saved or as empty', async () => {
    const before = { mode: process.env.TAX_STORAGE_MODE, url: process.env.DATABASE_URL };
    process.env.TAX_STORAGE_MODE = 'database';
    // Nothing listens here; never the database a developer may have configured.
    process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
    try {
      await jest.isolateModulesAsync(async () => {
        const unreachable = require('../modules/tax/taxDocuments.service');
        await expect(unreachable.saveW2({ ownerId: 'alice', taxYear: 2025, w2: W2 }))
          .rejects.toMatchObject({ statusCode: 503, code: 'STORAGE_UNAVAILABLE' });
        await expect(unreachable.listW2s('alice')).rejects.toMatchObject({ statusCode: 503 });
        await require('../config/database').closePool();
      });
    } finally {
      for (const [name, value] of [['TAX_STORAGE_MODE', before.mode], ['DATABASE_URL', before.url]]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
