const express = require('express');
const request = require('supertest');

jest.mock('../middleware/auth', () => ({
  authenticateToken: (req, _res, next) => { req.user = { id: 'alice', aal: 'aal2' }; next(); },
}));

const { durableStore } = require('../config/durableStore');
const logger = require('../config/logger');

/**
 * "Saved" has to mean saved. A configured database that cannot be reached is
 * a refusal the user sees, never a quiet switch to memory.
 */

const before = { ...process.env };
afterEach(() => {
  for (const name of ['DATABASE_URL', 'VERCEL', 'DATASET_STORAGE_MODE', 'AUDIT_STORAGE_MODE']) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  }
  jest.restoreAllMocks();
});

const store = (over = {}) => durableStore({ name: 'things', mode: 'auto', initialize: async () => {}, unavailable: 'Try again.', ...over });

describe('where a store keeps its data', () => {
  beforeEach(() => { jest.spyOn(logger, 'error').mockImplementation(() => {}); });

  test('no database: memory for a developer, refused on a Vercel deployment', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.VERCEL;
    expect(await store().ready()).toBe('memory');
    process.env.VERCEL = '1';
    await expect(store().ready()).rejects.toMatchObject({ statusCode: 503, code: 'STORAGE_UNAVAILABLE' });
    expect(await store({ mode: 'memory' }).ready()).toBe('memory');
  });

  test.each(['auto', 'database'])('mode %s: each failed start is refused, and the first good one sticks', async (mode) => {
    process.env.DATABASE_URL = 'postgres://somewhere';
    const initialize = jest.fn()
      .mockRejectedValueOnce(new Error('ECONNREFUSED secret-host'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue(undefined);
    const things = store({ mode, initialize });
    const refused = await things.ready().catch(e => e);
    expect(refused).toMatchObject({ statusCode: 503, code: 'STORAGE_UNAVAILABLE', message: 'Try again.' });
    await expect(things.ready()).rejects.toMatchObject({ statusCode: 503 });
    expect(await things.ready()).toBe('database');
    expect(await things.ready()).toBe('database');
    expect(initialize).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(logger.error.mock.calls)).toContain('ECONNREFUSED');
  });

  test('requests arriving together start it once', async () => {
    process.env.DATABASE_URL = 'postgres://somewhere';
    const initialize = jest.fn().mockResolvedValue(undefined);
    const things = store({ initialize });
    await Promise.all([things.ready(), things.ready(), things.ready()]);
    expect(initialize).toHaveBeenCalledTimes(1);
  });
});

describe('a database that cannot be reached', () => {
  test('an upload is not reported as saved, nor saved datasets as none', async () => {
    // Nothing listens here; never the database a developer may have configured.
    process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/none';
    process.env.DATASET_STORAGE_MODE = 'auto';
    process.env.AUDIT_STORAGE_MODE = 'auto';
    await jest.isolateModulesAsync(async () => {
      const app = express();
      app.use(express.json());
      app.use('/datasets', require('../api/v1/routes/datasets'));
      app.use('/audit', require('../api/v1/routes/audit'));
      const create = () => request(app).post('/datasets').send({ name: 'Sales', columns: [{ name: 'Amount', type: 'number' }] });
      // Twice: the first failure used to switch every later request to memory.
      for (let i = 0; i < 2; i++) {
        const created = await create();
        expect([created.status, created.body.error?.code]).toEqual([503, 'STORAGE_UNAVAILABLE']);
        expect(created.body.error.message).toContain('could not be reached');
        expect((await request(app).get('/datasets')).status).toBe(503);
        expect((await request(app).get('/audit/me')).status).toBe(503);
      }
      await require('../config/database').closePool();
    });
  });
});
