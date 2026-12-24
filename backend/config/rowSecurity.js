const { query } = require('./database');

/**
 * Turn on row security for a table this server creates.
 *
 * Supabase serves every table in the public schema over its REST API to anyone
 * holding the site's public key, and a table without row security is open to
 * all of them: uploaded datasets once were. With it on and no policy, only the
 * table's owner - this server - can reach the rows.
 *
 * Call it right after every CREATE TABLE. tests/rowSecurity.test.js fails if
 * one is missed. It checks first, so a server starting on a locked table does
 * not take the exclusive lock that ALTER TABLE needs.
 */
async function lockTable(table) {
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw new Error(`Not a table name: ${table}`);
  const { rows } = await query(`SELECT relrowsecurity AS locked FROM pg_class WHERE oid = $1::regclass`, [table]);
  if (!rows[0].locked) await query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`, []);
}

module.exports = { lockTable };
