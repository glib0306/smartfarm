// Migration runner test (no SmartFarm server needed): node server/tests/ts-run.js server/tests/migrations_test.ts
// Runs core/migrations.js against its own scratch database smartfarm_mtest and a temporary folder of migration files:
// applying in order, recording checksums, nothing twice, a changed applied file, a failing statement, a gap below the
// database version, the backup before a marked migration, and line endings. The scratch database is dropped at the end.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/* eslint-disable @typescript-eslint/no-var-requires */
interface MigrationInfo { version: number; name: string }
interface MigrationStatus {
  version: number;
  applied: Array<MigrationInfo & { baseline: boolean }>;
  pending: Array<MigrationInfo & { backup: boolean }>;
  changed: MigrationInfo[];
  gaps: MigrationInfo[];
}
type Query = (sql: string, params?: unknown[]) => Promise<any>;
interface Migrations {
  status(q: Query, dir?: string): Promise<MigrationStatus>;
  migrate(q: Query, opts: { dir: string; backup?: (m: MigrationInfo) => Promise<unknown>; log?: (t: string) => void }): Promise<MigrationInfo[]>;
  files(dir: string): Array<MigrationInfo & { checksum: string }>;
}
interface Conn { query(sql: string, params: unknown[], cb: (e: Error | null, rows: any) => void): void; end(cb: () => void): void }
const mig: Migrations = require('../backend/core/migrations');
const config: { db: { host: string; port: number; user: string; password: string } } = require('../backend/core/config');
const mysql: { createConnection(o: object): Conn } = require('mysql');
/* eslint-enable @typescript-eslint/no-var-requires */

const DB = 'smartfarm_mtest';
let fails = 0;
function check(label: string, ok: boolean, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info)));
}

const conn = mysql.createConnection({ host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password, multipleStatements: false });
const q: Query = (sql, params) => new Promise((resolve, reject) => conn.query(sql, params || [], (e, rows) => (e ? reject(e) : resolve(rows))));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-migrations-'));
const put = (file: string, text: string): void => fs.writeFileSync(path.join(dir, file), text);

async function failure(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try { await p; return { message: 'no error' }; } catch (e) { return e as { code?: string; message: string }; }
}

(async () => {
  await q('DROP DATABASE IF EXISTS `' + DB + '`');
  await q('CREATE DATABASE `' + DB + '`');
  await q('USE `' + DB + '`');

  // ---- empty database: the version table is created
  let st = await mig.status(q, dir);
  check('empty database: version 0, nothing pending', st.version === 0 && st.applied.length === 0 && st.pending.length === 0, st);

  // ---- the baseline of smartfarm.sql: versions recorded without a file
  await q("INSERT INTO sys_schema_migrations (version, name, checksum, applied_at) VALUES (1, '001_base', REPEAT('0', 64), NOW())");
  put('002_items.sql', '-- items\nCREATE TABLE items (id INT PRIMARY KEY, name VARCHAR(20) NOT NULL);\n');
  put('003_seed.sql', "INSERT INTO items VALUES (1, 'a');\nINSERT INTO items VALUES (2, 'b'); -- second\n");
  st = await mig.status(q, dir);
  check('baseline version listed as baseline, two files pending', st.version === 1 && st.applied[0].baseline && st.pending.map((p) => p.version).join() === '2,3', st);

  // ---- apply in order, record each
  const log: string[] = [];
  let done = await mig.migrate(q, { dir, log: (t) => log.push(t) });
  const rows = await q('SELECT COUNT(*) AS n FROM items');
  check('pending migrations applied in order', done.map((d) => d.version).join() === '2,3' && rows[0].n === 2 && log.length === 2, { done, rows });
  const rec = await q('SELECT version, checksum FROM sys_schema_migrations ORDER BY version');
  const byFile = mig.files(dir);
  check('each recorded with its checksum', rec.length === 3 && rec[1].checksum === byFile[0].checksum && rec[2].checksum === byFile[1].checksum);

  // ---- nothing twice
  done = await mig.migrate(q, { dir });
  check('a second run applies nothing', done.length === 0);

  // ---- line endings do not count
  put('003_seed.sql', "INSERT INTO items VALUES (1, 'a');\r\nINSERT INTO items VALUES (2, 'b'); -- second\r\n");
  st = await mig.status(q, dir);
  check('CRLF copy of an applied file is not a change', st.changed.length === 0, st.changed);

  // ---- an applied migration must not change
  put('003_seed.sql', "INSERT INTO items VALUES (1, 'a');\nINSERT INTO items VALUES (2, 'c');\n");
  let e = await failure(mig.migrate(q, { dir }));
  check('changed applied migration refused', e.code === 'MIGRATION_CHANGED' && /003_seed/.test(e.message), e);
  put('003_seed.sql', "INSERT INTO items VALUES (1, 'a');\nINSERT INTO items VALUES (2, 'b'); -- second\n");

  // ---- a failing statement stops, is not recorded, and can be fixed
  put('004_more.sql', "INSERT INTO items VALUES (3, 'c');\nINSERT INTO no_such_table VALUES (1);\n");
  e = await failure(mig.migrate(q, { dir }));
  st = await mig.status(q, dir);
  check('failing statement: stopped and not recorded', e.code === 'MIGRATION_FAILED' && /statement 2 of 2/.test(e.message) && st.version === 3, e);
  put('004_more.sql', "INSERT IGNORE INTO items VALUES (3, 'c');\n");
  done = await mig.migrate(q, { dir });
  check('fixed migration applied on the next run', done.length === 1 && done[0].version === 4 && (await q('SELECT COUNT(*) AS n FROM items'))[0].n === 3);

  // ---- no gaps below the database version
  put('006_later.sql', 'ALTER TABLE items ADD COLUMN qty INT NULL;\n');
  await mig.migrate(q, { dir });
  put('005_late.sql', 'UPDATE items SET name = name;\n');
  e = await failure(mig.migrate(q, { dir }));
  check('migration below the database version refused', e.code === 'MIGRATION_GAP' && /005_late/.test(e.message), e);
  fs.unlinkSync(path.join(dir, '005_late.sql'));

  // ---- backup before a marked migration
  put('007_drop.sql', '-- drops a column\n-- smartfarm: backup\nALTER TABLE items DROP COLUMN qty;\n');
  e = await failure(mig.migrate(q, { dir }));
  check('marked migration refused without a backup', e.code === 'MIGRATION_BACKUP', e);
  let colsAtBackup = -1;
  done = await mig.migrate(q, { dir, backup: async () => { colsAtBackup = (await q("SHOW COLUMNS FROM items LIKE 'qty'")).length; } });
  const colsAfter = (await q("SHOW COLUMNS FROM items LIKE 'qty'")).length;
  check('backup taken before the marked migration runs', done.length === 1 && colsAtBackup === 1 && colsAfter === 0, { colsAtBackup, colsAfter });

  // ---- a JavaScript migration: looks at the data, runs on the same connection
  put('008_js_step.js', "module.exports = { up: async function (q, log) { await q('CREATE TABLE IF NOT EXISTS js_made (id INT PRIMARY KEY)'); " +
    "var n = (await q('SELECT COUNT(*) AS n FROM items'))[0].n; await q('INSERT INTO js_made VALUES (?)', [n]); log('js step saw ' + n); } };\n");
  const jsLog: string[] = [];
  done = await mig.migrate(q, { dir, log: (t) => jsLog.push(t) });
  const made = await q('SELECT id FROM js_made');
  check('JavaScript migration applied and recorded', done.length === 1 && done[0].name === '008_js_step' && made.length === 1 && made[0].id === 3 &&
    jsLog.some((t) => /js step saw 3/.test(t)), { done, made, jsLog });
  put('009_js_fails.js', "module.exports = { up: async function (q) { await q('SELECT * FROM no_such_js_table'); } };\n");
  e = await failure(mig.migrate(q, { dir }));
  check('failing JavaScript migration stops and is not recorded', e.code === 'MIGRATION_FAILED' && /009_js_fails/.test(e.message) && (await mig.status(q, dir)).version === 8, e);
  fs.unlinkSync(path.join(dir, '009_js_fails.js'));

  // ---- bad file names
  put('8_wrong.sql', 'SELECT 1;\n');
  e = await failure(mig.status(q, dir));
  check('badly named file refused', /NNN_name\.sql/.test(e.message), e);
  fs.unlinkSync(path.join(dir, '8_wrong.sql'));

  // ---- the real folder of the project is valid
  const real = mig.files(path.join(__dirname, '..', 'database', 'migrations'));
  check('project migrations folder: names valid, versions above the baseline', real.every((m) => m.version > 6), real.map((m) => m.name));

  await q('DROP DATABASE `' + DB + '`');
  fs.rmdirSync(dir, { recursive: true });

  // ---- migration 007 on the farm database (the server applies it at start): every link present and enforced
  /* eslint-disable @typescript-eslint/no-var-requires */
  const links: string[][] = require('../database/migrations/007_foreign_keys.js').LINKS;
  /* eslint-enable @typescript-eslint/no-var-requires */
  const farm = config.db as unknown as { database: string };
  const farmDb = farm.database || 'smartfarm';
  await q('USE `' + farmDb + '`');
  const ver = (await q('SELECT MAX(version) AS v FROM sys_schema_migrations'))[0].v;
  if (ver >= 7) {
    const have: Record<string, string> = {};
    (await q('SELECT constraint_name AS n, delete_rule AS d FROM information_schema.referential_constraints WHERE constraint_schema = ?', [farmDb]))
      .forEach((r: { n: string; d: string }) => { have[r.n] = r.d; });
    const fkName = (l: string[]): string => ('fk_' + l[0] + '_' + l[1]).slice(0, 64);
    const missing = links.filter((l) => !have[fkName(l)]).map(fkName);
    check('007: every foreign key of the migration is in the farm database', missing.length === 0, missing.slice(0, 5));
    const nullable = links.filter((l) => l[3] === 'SET NULL');
    check('007: the two optional links are SET NULL', nullable.length === 2 && nullable.every((l) => have[fkName(l)] === 'SET NULL'), nullable);
    await q('START TRANSACTION');
    const inUse = (await q('SELECT cultivar_id AS id FROM fields LIMIT 1'))[0].id;
    const del = await failure(q('DELETE FROM cultivars WHERE id = ?', [inUse]));
    const ins = await failure(q("INSERT INTO cps_readings (sensor_id, metric, value, measured_at, received_at, quality, source) VALUES (999999, 'temperature', 1, NOW(), NOW(), 'ok', 'manual')"));
    await q('ROLLBACK');
    check('007: a variety used by fields cannot be deleted', del.code === 'ER_ROW_IS_REFERENCED_2', del);
    check('007: a reading of an unknown sensor is refused', ins.code === 'ER_NO_REFERENCED_ROW_2', ins);
    // the API answers such a refusal as 409 / 400 naming the table, not as a server error
    /* eslint-disable @typescript-eslint/no-var-requires */
    const http: { errorHandler(err: unknown, req: unknown, res: unknown, next: unknown): void } = require('../backend/core/http');
    /* eslint-enable @typescript-eslint/no-var-requires */
    const answer = (err: unknown): { status: number; body: Record<string, unknown> } => {
      const r = { status: 0, body: {} as Record<string, unknown> };
      http.errorHandler(err, {}, { status(s: number) { r.status = s; return this; }, json(b: Record<string, unknown>) { r.body = b; } }, null);
      return r;
    };
    const a409 = answer(Object.assign(new Error('x'), { code: 'ER_ROW_IS_REFERENCED_2', sqlMessage: (del as { sqlMessage?: string }).sqlMessage }));
    const a400 = answer(Object.assign(new Error('x'), { code: 'ER_NO_REFERENCED_ROW_2', sqlMessage: (ins as { sqlMessage?: string }).sqlMessage }));
    check('007: in-use refusal answered 409 naming the table', a409.status === 409 && a409.body.refusal === 'in_use' && a409.body.table === 'fields', a409);
    check('007: missing reference answered 400 naming the column', a400.status === 400 && a400.body.column === 'sensor_id', a400);
  } else {
    console.log('SKIP 007 checks: the farm database is at version ' + ver + ' (start the server once to migrate it)');
  }
  conn.end(() => undefined);
  console.log(fails ? fails + ' FAILURES' : 'ALL PASSED');
  process.exitCode = fails ? 1 : 0;
})().catch((err: Error) => {
  console.log('FAIL ' + err.message);
  q('DROP DATABASE IF EXISTS `' + DB + '`').catch(() => undefined).then(() => conn.end(() => undefined));
  process.exitCode = 1;
});
