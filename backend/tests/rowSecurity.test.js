const fs = require('node:fs');
const path = require('node:path');

/**
 * Every table is locked where it is created. Supabase serves a table without
 * row security to anyone with the site's public key, so this reads the source
 * itself: it needs no database, and it sees a table the day it is added.
 */

const ROOT = path.join(__dirname, '..', '..');
const SKIP = new Set(['node_modules', '.git', 'dist', 'tests', '__tests__', 'engine']);

const filesUnder = (dir, extensions) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : filesUnder(full, extensions);
  return extensions.includes(path.extname(entry.name)) ? [full] : [];
});

const NAME = String.raw`(?:"?public"?\.)?"?([\w$\{\}.]+)"?`;
const CREATE = new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}`, 'gi');
const ENABLE = new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${NAME}\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY`, 'gi');
const LOCK = /\blockTable\(\s*['"](\w+)['"]\s*\)/g;

const names = (text, pattern) => [...text.matchAll(pattern)].map(match => match[1].toLowerCase());
const withoutComments = (text, sql) =>
  sql ? text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '') : text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Tables a file creates and does not lock. */
const openTables = (source, sql) => {
  const text = withoutComments(source, sql);
  const locked = new Set(names(text, sql ? ENABLE : LOCK));
  return [...new Set(names(text, CREATE))].filter(table => !locked.has(table));
};

describe('every table is locked where it is created', () => {
  const sources = [
    ...filesUnder(path.join(ROOT, 'backend'), ['.js', '.cjs', '.mjs']),
    ...filesUnder(ROOT, ['.sql']),
  ].map(file => ({ file: path.relative(ROOT, file), sql: file.endsWith('.sql'), source: fs.readFileSync(file, 'utf8') }));

  test('no file leaves one open', () => {
    const open = sources.flatMap(({ file, sql, source }) => openTables(source, sql).map(table => `${file}: ${table}`));
    expect(open).toEqual([]);
  });

  test('the check sees the tables that exist', () => {
    const seen = new Set(sources.flatMap(({ sql, source }) => names(withoutComments(source, sql), CREATE)));
    for (const table of ['analytics_datasets', 'analytics_dataset_rows', 'audit_events', 'tax_documents', 'api_jobs', 'customers', 'push_subscriptions']) {
      expect([...seen]).toContain(table);
    }
  });

  test('and an open one', () => {
    expect(openTables('await query(`CREATE TABLE IF NOT EXISTS notes (id INT)`);', false)).toEqual(['notes']);
    expect(openTables("await query(`create table notes (id INT)`);\n// lockTable('notes')\n", false)).toEqual(['notes']);
    expect(openTables("await query(`CREATE TABLE notes (id INT)`); await lockTable('notes');", false)).toEqual([]);
    expect(openTables('CREATE TABLE public.notes (id INT);\n-- ALTER TABLE notes ENABLE ROW LEVEL SECURITY;', true)).toEqual(['notes']);
    expect(openTables('CREATE TABLE "public"."notes" (id INT); ALTER TABLE notes ENABLE ROW LEVEL SECURITY;', true)).toEqual([]);
  });
});
