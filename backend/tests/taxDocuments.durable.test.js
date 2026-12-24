const path = require('node:path');
const crypto = require('node:crypto');

// Real Postgres, in a schema of its own that is dropped afterwards: this suite
// builds the table in its first shape, which must never touch a real one.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const realUrl = String(process.env.DATABASE_URL || '').trim();
const SCHEMA = `tax_test_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
if (realUrl) {
  const url = new URL(realUrl);
  url.searchParams.set('options', `-c search_path=${SCHEMA}`);
  process.env.DATABASE_URL = url.toString();
}
process.env.TAX_STORAGE_MODE = 'database';
process.env.FIELD_ENCRYPTION_KEYS = `a:${crypto.randomBytes(32).toString('base64')}`;
process.env.FIELD_ENCRYPTION_ACTIVE_KEY_ID = 'a';

const describeDurable = realUrl ? describe : describe.skip;
if (!realUrl) {
  // eslint-disable-next-line no-console
  console.warn('\n  DATABASE_URL is not set - the durable tax document tests were SKIPPED.\n');
}

describeDurable('tax_documents in Postgres', () => {
  const { query, closePool } = require('../config/database');
  const service = require('../modules/tax/taxDocuments.service');

  beforeAll(async () => {
    await query(`CREATE SCHEMA ${SCHEMA}`, []);
    // The table as it was when only W-2s were kept.
    await query(
      `CREATE TABLE ${SCHEMA}.tax_documents (
        id UUID PRIMARY KEY, owner_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('w2')), tax_year INTEGER NOT NULL,
        payload TEXT NOT NULL CHECK (payload LIKE 'enc:v1:%'), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      []
    );
    const old = require('../modules/security/fieldCrypto').encryptValue({ wages: 123 });
    await query(`INSERT INTO ${SCHEMA}.tax_documents (id, owner_id, kind, tax_year, payload) VALUES ($1, 'alice', 'w2', 2025, $2)`, [crypto.randomUUID(), old]);
  });

  afterAll(async () => {
    await query(`DROP SCHEMA ${SCHEMA} CASCADE`, []);
    await closePool();
  });

  test('an older table keeps its W-2s and takes 1099s, listed and deleted apart', async () => {
    const saved = await service.save1099({ ownerId: 'alice', taxYear: 2025, form: { kind: 'interest', payer: 'Bank', boxes: { interest: 5 } } });
    expect((await service.listW2s('alice')).map(d => d.w2)).toEqual([{ wages: 123 }]);
    expect((await service.list1099s('alice')).map(d => [d.id, d.form.boxes.interest])).toEqual([[saved.id, 5]]);
    await expect(service.deleteDocument({ ownerId: 'alice', id: saved.id, kind: 'w2' })).rejects.toMatchObject({ statusCode: 404 });
    await service.deleteDocument({ ownerId: 'alice', id: saved.id, kind: '1099' });
    expect(await service.list1099s('alice')).toEqual([]);
  });

  test('the table still refuses other kinds and anything not encrypted', async () => {
    const insert = (kind, payload) => query(`INSERT INTO tax_documents (id, owner_id, kind, tax_year, payload) VALUES ($1, 'x', $2, 2025, $3)`, [crypto.randomUUID(), kind, payload]);
    await expect(insert('other', 'enc:v1:a')).rejects.toThrow(/tax_documents_kind_check/);
    await expect(insert('1099', '{"interest":5}')).rejects.toThrow(/check constraint/);
  });

  test('row security is on, so the site\'s public key opens nothing', async () => {
    const { rows } = await query(`SELECT relrowsecurity FROM pg_class WHERE oid = 'tax_documents'::regclass`, []);
    expect(rows).toEqual([{ relrowsecurity: true }]);
  });

  test('a second server process starts on the finished table without changing it', async () => {
    await jest.isolateModulesAsync(async () => {
      const again = require('../modules/tax/taxDocuments.service');
      expect(await again.listW2s('alice')).toHaveLength(1);
      await require('../config/database').closePool();
    });
  });
});
