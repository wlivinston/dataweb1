const path = require('node:path');
const crypto = require('node:crypto');

// Real Postgres, in a schema of its own that is dropped afterwards.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const realUrl = String(process.env.DATABASE_URL || '').trim();
const SCHEMA = `lock_test_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
if (realUrl) {
  const url = new URL(realUrl);
  url.searchParams.set('options', `-c search_path=${SCHEMA}`);
  process.env.DATABASE_URL = url.toString();
}
for (const name of ['DATASET', 'AUDIT', 'TAX', 'JOB']) process.env[`${name}_STORAGE_MODE`] = 'database';

const describeDurable = realUrl ? describe : describe.skip;
if (!realUrl) {
  // eslint-disable-next-line no-console
  console.warn('\n  DATABASE_URL is not set - the durable row security tests were SKIPPED.\n');
}

describeDurable('the tables this server creates', () => {
  const { query, closePool } = require('../config/database');
  const { lockTable } = require('../config/rowSecurity');
  const tables = async () => (await query(
    `SELECT relname AS name, relrowsecurity AS locked FROM pg_class WHERE relnamespace = '${SCHEMA}'::regnamespace AND relkind = 'r' ORDER BY 1`, []
  )).rows;

  beforeAll(async () => { await query(`CREATE SCHEMA ${SCHEMA}`, []); });
  afterAll(async () => {
    await query(`DROP SCHEMA ${SCHEMA} CASCADE`, []);
    await closePool();
  });

  test('are locked, and the stores still read and write them', async () => {
    const datasets = require('../modules/datasets/datasets.repository');
    const audit = require('../modules/audit/audit.repository');
    const tax = require('../modules/tax/taxDocuments.repository');
    // As a database from before: open, until the store starts.
    await query(`CREATE TABLE ${SCHEMA}.audit_events (id BIGSERIAL PRIMARY KEY, occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), actor_id TEXT, action TEXT NOT NULL,
      target_type TEXT, target_id TEXT, outcome TEXT NOT NULL, ip_hash TEXT, user_agent TEXT, details JSONB NOT NULL DEFAULT '{}'::jsonb)`, []);

    expect(await datasets.storageMode()).toBe('database');
    await audit.append({ actorId: 'a', action: 'dataset.read', targetType: null, targetId: null, outcome: 'ok', details: {} });
    expect(await audit.listForActor('a', 5)).toHaveLength(1);
    expect(await tax.listForOwner('a', 'w2')).toEqual([]);
    await require('../modules/jobs/jobs.repository').ensureReady();
    expect(await tables()).toEqual(['analytics_dataset_rows', 'analytics_datasets', 'api_jobs', 'audit_events', 'tax_documents'].map(name => ({ name, locked: true })));
  });

  test('locking refuses anything that is not a plain table name', async () => {
    await expect(lockTable('a; DROP TABLE b')).rejects.toThrow('Not a table name');
  });
});
