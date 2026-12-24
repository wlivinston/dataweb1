const { randomUUID } = require('crypto');
const { query } = require('../../config/database');
const logger = require('../../config/logger');
const { ApiError } = require('../common/apiError');

/**
 * Stored tax documents (W-2s and 1099s).
 *
 * The document itself - box amounts, employer - is held ONLY as one encrypted
 * value (`payload`, enc:v1:... from fieldCrypto). The database never sees it
 * in the clear. The tax year and kind are kept readable so a user's documents
 * can be listed by year. Which 1099 it is stays inside the encrypted value.
 *
 * Durable when DATABASE_URL is set, in-memory otherwise (and in tests), never
 * fatal at import time. With a database configured there is NO falling back to
 * memory: a W-2 kept only by one server process would be reported as saved and
 * then be gone. The request is refused, and the next one tries again.
 */

const KINDS = ['w2', '1099'];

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
    await query(
      `CREATE TABLE IF NOT EXISTS tax_documents (
        id UUID PRIMARY KEY,
        owner_id TEXT NOT NULL,
        kind TEXT NOT NULL CONSTRAINT tax_documents_kind_check CHECK (kind IN ('w2', '1099')),
        tax_year INTEGER NOT NULL,
        payload TEXT NOT NULL CHECK (payload LIKE 'enc:v1:%'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      []
    );
    await query(`CREATE INDEX IF NOT EXISTS idx_tax_documents_owner ON tax_documents (owner_id, tax_year, created_at)`, []);
    const [state] = (await query(
      `SELECT c.relrowsecurity AS row_security,
              COALESCE((SELECT pg_get_constraintdef(k.oid) FROM pg_constraint k
                        WHERE k.conrelid = c.oid AND k.conname = 'tax_documents_kind_check'), '') AS kinds
       FROM pg_class c WHERE c.oid = 'tax_documents'::regclass`,
      []
    )).rows;
    // A table made when only W-2s were kept refuses any other kind.
    if (!KINDS.every(kind => state.kinds.includes(`'${kind}'`))) {
      await query(
        `ALTER TABLE tax_documents
           DROP CONSTRAINT IF EXISTS tax_documents_kind_check,
           ADD CONSTRAINT tax_documents_kind_check CHECK (kind IN ('w2', '1099'))`,
        []
      );
    }
    // Supabase serves every table without row security to anyone holding the
    // site's public key. This server owns the table, so it is not affected.
    if (!state.row_security) await query(`ALTER TABLE tax_documents ENABLE ROW LEVEL SECURITY`, []);
    durableEnabled = true;
    logger.info('using durable database-backed tax document storage');
    initialized = true;
  })();
  try {
    await initializationPromise;
  } catch (error) {
    initializationPromise = null;
    logger.error({ err: error?.message || error }, 'tax document storage unavailable');
    throw new ApiError(503, 'STORAGE_UNAVAILABLE', 'Your tax documents could not be reached just now. Nothing was changed. Try again in a moment.');
  }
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

/** The owner's documents of one kind. */
async function listForOwner(ownerId, kind) {
  await ensureReady();
  if (!durableEnabled) {
    return [...memory.values()]
      .filter(row => row.owner_id === ownerId && row.kind === kind)
      .sort((a, b) => a.tax_year - b.tax_year || a.created_at - b.created_at)
      .map(toDocument);
  }
  const result = await query(
    `SELECT id, owner_id, kind, tax_year, payload, created_at FROM tax_documents
     WHERE owner_id = $1 AND kind = $2 ORDER BY tax_year, created_at`,
    [ownerId, kind]
  );
  return result.rows.map(toDocument);
}

/** How many documents of every kind the owner keeps. */
async function countForOwner(ownerId) {
  await ensureReady();
  if (!durableEnabled) return [...memory.values()].filter(row => row.owner_id === ownerId).length;
  return (await query(`SELECT COUNT(*)::int AS count FROM tax_documents WHERE owner_id = $1`, [ownerId])).rows[0].count;
}

/** Deletes only the owner's own document of that kind; false when there is none. */
async function remove(id, ownerId, kind) {
  await ensureReady();
  if (!durableEnabled) {
    const row = memory.get(id);
    if (!row || row.owner_id !== ownerId || row.kind !== kind) return false;
    memory.delete(id);
    return true;
  }
  const result = await query(`DELETE FROM tax_documents WHERE id = $1 AND owner_id = $2 AND kind = $3`, [id, ownerId, kind]);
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
