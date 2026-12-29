const logger = require('./logger');
const { ApiError } = require('../modules/common/apiError');

/**
 * Where a store keeps its data: the database, or memory.
 *
 * Memory is for tests and for a developer with no Postgres. It is NEVER a
 * stand-in for a database that is configured but cannot be reached: the
 * server would answer "saved", and the data would be gone with the process.
 * It also stayed that way, because the choice was made once, so one failed
 * start hid every stored dataset until the process ended. A failed start is
 * now refused with 503, and the next request tries again.
 *
 * On Vercel memory lasts minutes and is not shared between instances, so a
 * deployment with no database refuses too, unless memory is asked for by name.
 *
 * `initialize` creates the tables. `ready()` resolves to 'database' or 'memory'.
 */
function durableStore({ name, mode, initialize, unavailable }) {
  let settled = null;
  let starting = null;

  const refuse = (reason) => {
    logger.error({ err: reason, store: name }, 'durable storage unavailable, request refused');
    return new ApiError(503, 'STORAGE_UNAVAILABLE', unavailable);
  };

  async function start() {
    if (mode === 'memory') return 'memory';
    if (mode !== 'database' && !String(process.env.DATABASE_URL || '').trim()) {
      if (process.env.VERCEL) throw refuse('DATABASE_URL is not set on this deployment');
      return 'memory';
    }
    try {
      await initialize();
    } catch (error) {
      throw refuse(error?.message || String(error));
    }
    logger.info({ store: name }, 'using durable database-backed storage');
    return 'database';
  }

  async function ready() {
    if (settled) return settled;
    starting ??= start().finally(() => { starting = null; });
    settled = await starting;
    return settled;
  }

  return { ready };
}

module.exports = { durableStore };
