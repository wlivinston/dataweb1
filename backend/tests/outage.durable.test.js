const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');

// Real Postgres behind a door this suite can shut: a database that is away
// when the server starts, comes back, and later drops its connections.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const realUrl = String(process.env.DATABASE_URL || '').trim();
const SCHEMA = `outage_test_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
const describeDurable = realUrl ? describe : describe.skip;
if (!realUrl) {
  // eslint-disable-next-line no-console
  console.warn('\n  DATABASE_URL is not set - the database outage tests were SKIPPED.\n');
}
process.env.DATASET_STORAGE_MODE = 'auto';
process.env.AUDIT_STORAGE_MODE = 'auto';

describeDurable('a database that goes away and comes back', () => {
  const sockets = new Set();
  let port;
  let door;
  const open = () => new Promise((resolve) => {
    const target = new URL(realUrl);
    door = net.createServer((client) => {
      const server = net.connect(Number(target.port || 5432), target.hostname);
      for (const [from, to] of [[client, server], [server, client]]) {
        sockets.add(from);
        from.pipe(to);
        from.on('error', () => {});
        from.on('close', () => { sockets.delete(from); to.destroy(); });
      }
    }).listen(port || 0, '127.0.0.1', () => { port = door.address().port; resolve(); });
  });
  const shut = () => new Promise((resolve) => {
    door.close(resolve);
    for (const socket of sockets) socket.destroy();
  });

  test('refuses while it is away, saves once it is back, and survives a dropped connection', async () => {
    await open();
    const url = new URL(realUrl);
    url.hostname = '127.0.0.1';
    url.port = String(port);
    url.searchParams.set('options', `-c search_path=${SCHEMA}`);
    process.env.DATABASE_URL = url.toString();
    const { query, closePool } = require('../config/database');
    const datasets = require('../modules/datasets/datasets.repository');
    const audit = require('../modules/audit/audit.service');
    const trail = require('../modules/audit/audit.repository');
    const create = () => datasets.createDataset({ ownerId: 'alice', name: 'Sales', columns: [{ name: 'Amount', type: 'number' }] });
    const event = () => audit.record({ actorId: 'alice', action: 'dataset.create', targetType: 'dataset' });

    await query(`CREATE SCHEMA ${SCHEMA}`, []);
    try {
      await shut();
      await expect(create()).rejects.toMatchObject({ statusCode: 503 });
      expect(await event()).toBeNull();

      await open();
      const saved = await create();
      await event();
      const stored = async (table) => (await query(`SELECT COUNT(*)::int AS n FROM ${SCHEMA}.${table}`, [])).rows[0].n;
      expect([await stored('analytics_datasets'), await stored('audit_events')]).toEqual([1, 1]);
      expect(await trail.listForActor('alice', 5)).toHaveLength(1);

      await shut();
      await new Promise(resolve => setTimeout(resolve, 50));
      await expect(create()).rejects.toThrow();
      await open();
      expect((await datasets.listDatasets('alice')).map(d => d.id)).toEqual([saved.id]);
    } finally {
      await query(`DROP SCHEMA ${SCHEMA} CASCADE`, []);
      await closePool();
      await shut();
    }
  }, 30_000);
});
