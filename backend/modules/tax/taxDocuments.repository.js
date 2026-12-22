const { randomUUID } = require('crypto');
const { query } = require('../../config/database');
const logger = require('../../config/logger');

/**
 * Stored tax documents (W-2s).
 *
 * The document itself - box amounts, employer - is held ONLY as one encrypted
 * value (`payload`, enc:v1:... from fieldCrypto). The database never sees it
 * in the clear. The tax year and kind are kept readable so a user's documents
 * can be listed by year; they say nothing about the person.
 *
 * Same storage contract as datasets: durable when DATABASE_URL is set,
 * in-memory otherwise (and in tests), never fatal at import time.
 */

const STORAGE_MODE = String(process.env.TAX_STORAGE_MODE || process.env.DATASET_STORAGE_MODE || 'auto').trim().toLowerCase();

const memory = new Map();
let initialized = false;
let durableEnabled = false;
let initializationPromise = null;

const shouldTryDurableStore = () => {
  if (STORAGE_MODE === 'memory') return false;
  if (STORAGE_MODE === 'database') return true;
  return Boolean(String(process.env.DATABASE_URL || '').trim());
};

async function ensureReady() {
  if (initialized) return;
  initializationPromise ??= (async () => {
    if (!shouldTryDurableStore()) {
      initialized = true;
      return;
    }
    try {
      await query(
        `CREATE TABLE IF NOT EXISTS tax_documents (
          id UUID PRIMARY KEY,
          owner_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('w2')),
          tax_year INTEGER NOT NULL,
          payload TEXT NOT NULL CHECK (payload LIKE 'enc:v1:%'),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        []
      );
      await query(`CREATE INDEX IF NOT EXISTS idx_tax_documents_owner ON tax_documents (owner_id, tax_year, created_at)`, []);
      durableEnabled = true;
      logger.info('using durable database-backed tax document storage');
    } catch (error) {
      durableEnabled = false;
      logger.warn({ err: error?.message || error }, 'durable tax document storage unavailable, falling back to in-memory');
    }
    initialized = true;
  })();
  await initializationPromise;
}

const toDocument = (row) => ({
  id: row.id,
  ownerId: row.owner_id,
  kind: row.kind,
  taxYear: Number(row.tax_year),
  payload: row.payload,
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
});

async function create({ ownerId, kind, taxYear, payload }) {
  await ensureReady();
  const row = { id: randomUUID(), owner_id: ownerId, kind, tax_year: taxYear, payload, created_at: new Date() };
  if (!durableEnabled) {
    memory.set(row.id, row);
    return toDocument(row);
  }
  const result = await query(
    `INSERT INTO tax_documents (id, owner_id, kind, tax_year, payload) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, owner_id, kind, tax_year, payload, created_at`,
    [row.id, ownerId, kind, taxYear, payload]
  );
  return toDocument(result.rows[0]);
}

async function listForOwner(ownerId) {
  await ensureReady();
  if (!durableEnabled) {
    return [...memory.values()]
      .filter(row => row.owner_id === ownerId)
      .sort((a, b) => a.tax_year - b.tax_year || a.created_at - b.created_at)
      .map(toDocument);
  }
  const result = await query(
    `SELECT id, owner_id, kind, tax_year, payload, created_at FROM tax_documents
     WHERE owner_id = $1 ORDER BY tax_year, created_at`,
    [ownerId]
  );
  return result.rows.map(toDocument);
}

async function countForOwner(ownerId) {
  return (await listForOwner(ownerId)).length;
}

/** Deletes only the owner's own document; false when there is none. */
async function remove(id, ownerId) {
  await ensureReady();
  if (!durableEnabled) {
    const row = memory.get(id);
    if (!row || row.owner_id !== ownerId) return false;
    memory.delete(id);
    return true;
  }
  const result = await query(`DELETE FROM tax_documents WHERE id = $1 AND owner_id = $2`, [id, ownerId]);
  return result.rowCount > 0;
}

/** The raw stored rows, for tests that check nothing is stored in the clear. */
async function __rawRows() {
  await ensureReady();
  if (!durableEnabled) return [...memory.values()];
  return (await query(`SELECT * FROM tax_documents`, [])).rows;
}

function __reset() {
  memory.clear();
}

module.exports = { create, listForOwner, countForOwner, remove, __rawRows, __reset };
