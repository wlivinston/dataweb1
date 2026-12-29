// backend/config/database.js
const { Pool } = require('pg');
const { supabase, hasServiceKey } = require('./supabase');
const logger = require('./logger');

const connectionString = (process.env.DATABASE_URL || '').trim();
// Without a limit a request waits for an unreachable database until Vercel cuts
// it off at 30s, and the user is told nothing. A refused request makes at most
// two attempts (its own and the audit event's), so both fit.
const pgPool = connectionString ? new Pool({ connectionString, connectionTimeoutMillis: 10_000 }) : null;
// An idle connection that the database drops emits 'error' on the pool;
// unhandled, that ends the process. The next query opens a new one.
if (pgPool) pgPool.on('error', (err) => logger.warn({ err: err.message }, 'idle postgres connection lost'));

function isSqlStatement(value) {
  return /^\s*(select|insert|update|delete|with|create|alter|drop|truncate)\b/i.test(value);
}

// Optional connectivity check; NEVER throws.
async function connectDB() {
  if (pgPool) {
    try {
      await pgPool.query('SELECT 1');
      logger.info('postgres connection ok');
      return;
    } catch (err) {
      logger.warn({ err: err.message }, 'postgres ping failed');
    }
  }

  if (!hasServiceKey || !supabase) {
    logger.warn('skipping supabase ping: env not configured');
    return;
  }

  try {
    const { data, error } = await supabase.from('blog_posts').select('id').limit(1);
    if (error) {
      logger.warn({ err: error.message }, 'supabase ping failed');
      return;
    }
    logger.info({ rows: data?.length || 0 }, 'supabase connection ok');
  } catch (err) {
    logger.warn({ err: err.message }, 'supabase ping threw');
  }
}

// Supports either SQL-style calls (query(sql, params)) or Supabase table/op calls.
async function query(sqlOrTable, paramsOrOp = []) {
  if (typeof sqlOrTable === 'string' && isSqlStatement(sqlOrTable)) {
    if (!pgPool) {
      throw new Error('DATABASE_URL not configured for SQL query mode.');
    }

    const start = Date.now();
    const result = await pgPool.query(sqlOrTable, Array.isArray(paramsOrOp) ? paramsOrOp : []);
    const ms = Date.now() - start;
    logger.debug({ mode: 'sql', ms, rows: result.rowCount || 0 }, 'query');
    return result;
  }

  if (!hasServiceKey || !supabase) {
    throw new Error('Supabase client not configured (missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY).');
  }

  const table = sqlOrTable;
  const op = paramsOrOp || {};
  const start = Date.now();
  let req = supabase.from(table);

  try {
    switch (op.type) {
      case 'select': {
        req = req.select(op.select || '*');
        if (op.match) req = req.match(op.match);
        if (op.order) {
          const col = typeof op.order === 'string' ? op.order : op.order.column;
          const asc = typeof op.order === 'object' ? !!op.order.ascending : false;
          req = req.order(col, { ascending: asc });
        }
        if (op.range) req = req.range(op.range.from ?? 0, op.range.to ?? 999);
        break;
      }
      case 'insert':
        req = req.insert(op.data);
        break;
      case 'update':
        req = req.update(op.data).match(op.match || {});
        break;
      case 'delete':
        req = req.delete().match(op.match || {});
        break;
      default:
        throw new Error(`Unknown operation type: ${op.type}`);
    }

    const { data, error } = await req;
    const ms = Date.now() - start;
    logger.debug({ mode: 'supabase', table, type: op.type, ms, rows: Array.isArray(data) ? data.length : 0 }, 'query');
    if (error) throw error;
    return { data, error: null };
  } catch (error) {
    logger.error({ err: error.message }, 'query error');
    throw error;
  }
}

/**
 * Run several statements as one transaction, on ONE connection.
 *
 * query() cannot do this, for two separate reasons, and both are quiet:
 *
 *   1. isSqlStatement() does not recognise BEGIN, COMMIT or ROLLBACK, so those
 *      calls fall through to the Supabase branch and throw.
 *   2. Even if they matched, pgPool.query() takes whatever connection is free
 *      for each call. BEGIN would run on one connection and the INSERT on
 *      another, so the work would commit outside any transaction and a failure
 *      halfway through would have nothing to roll back - while looking, from
 *      the calling code, exactly like a working transaction.
 *
 * The callback is handed a run(sql, params) bound to the checked-out client.
 * Using the module-level query() inside it silently escapes the transaction,
 * which is why the callback receives its own runner rather than relying on
 * the caller to remember.
 */
async function withTransaction(run) {
  if (!pgPool) {
    throw new Error('DATABASE_URL not configured for transactional work.');
  }

  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const result = await run((sql, params = []) => client.query(sql, params));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      logger.error({ err: rollbackError.message }, 'transaction rollback failed');
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Release every pooled connection.
 *
 * The pool is created at module load and nothing ever closed it, so a process
 * that has touched Postgres will not exit on its own. Jest reports this as
 * "did not exit one second after the test run" and then force-kills the
 * worker, which is a warning that trains people to ignore warnings.
 *
 * Safe to call when no pool exists, and safe to call twice - pg's end() is
 * idempotent after the first call resolves - so a caller does not have to
 * know whether a database was configured.
 */
async function closePool() {
  if (!pgPool) return;
  try {
    await pgPool.end();
  } catch (err) {
    logger.warn({ err: err.message }, 'closing the postgres pool failed');
  }
}

module.exports = { connectDB, query, withTransaction, closePool };

