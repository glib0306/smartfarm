// Table ownership (server/backend/core/ownership.js): node server/tests/ts-run.js server/tests/ownership_test.ts
// Scans the server code for SQL writes and checks that each one is by the owning module or by a declared link,
// that every declared link is still used, and that the map covers exactly the tables of the database. No server needed.
/* eslint-disable @typescript-eslint/no-var-requires */
interface Write { table: string; module: string; file: string }
const scanner: { scan(): Write[]; reads(): Write[]; moduleOf(file: string): string } = require('./ownership_scan');
const own: {
  LINKS: Array<{ table: string; module: string; reason: string }>;
  READS: Array<{ module: string; owner: string; tables: string; reason: string }>; SHARED: string[];
  mayRead(m: string, t: string): boolean;
  ownerOf(t: string): string | null; mayWrite(m: string, t: string): boolean; tables(): string[];
} = require('../backend/core/ownership');
const db: { query(sql: string, p?: unknown[]): Promise<any>; pool: { end(cb: () => void): void } } = require('../backend/core/db');
/* eslint-enable @typescript-eslint/no-var-requires */

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info).slice(0, 600)));
}

(async () => {
  const writes = scanner.scan();
  check('the scan finds the writes of every module', ['erp', 'mes', 'cps', 'hardware', 'backup', 'platform'].every((m) => writes.some((w) => w.module === m)),
    Array.from(new Set(writes.map((w) => w.module))));
  check('the scan sees writes through registers and declared dynamic writes', writes.some((w) => w.table === 'growth_surveys') && writes.some((w) => w.table === 'hr_career'));
  check('module of a file: routes/hardware.js is hardware, core is platform, mes is mes',
    scanner.moduleOf(__dirname + '/../backend/routes/hardware.js') === 'hardware' && scanner.moduleOf(__dirname + '/../backend/core/db.js') === 'platform' &&
    scanner.moduleOf(__dirname + '/../backend/mes/routes/farm.js') === 'mes');

  const unowned = Array.from(new Set(writes.filter((w) => !own.ownerOf(w.table)).map((w) => w.table + ' (' + w.file + ')')));
  check('every written table has an owner', unowned.length === 0, unowned);
  const undeclared = Array.from(new Set(writes.filter((w) => own.ownerOf(w.table) && !own.mayWrite(w.module, w.table))
    .map((w) => w.module + ' writes ' + w.table + ' (owner ' + own.ownerOf(w.table) + ') in ' + w.file)));
  check('no module writes another module\'s table without a declared link', undeclared.length === 0, undeclared);
  const stale = own.LINKS.filter((l) => !writes.some((w) => w.table === l.table && w.module === l.module)).map((l) => l.module + ' -> ' + l.table);
  check('every declared link is still used (remove the ones that are not)', stale.length === 0, stale);
  check('every link states its reason and is not to the owner itself', own.LINKS.every((l) => l.reason.length > 10 && own.ownerOf(l.table) !== l.module));

  // reads across modules (SAD 6.3): shared reference data, or a declared read with its reason
  const reads = scanner.reads();
  check('the read scan finds reads in every module', ['erp', 'mes', 'cps', 'hardware', 'backup', 'platform'].every((m) => reads.some((r) => r.module === m)));
  const undeclaredReads = Array.from(new Set(reads.filter((r) => own.ownerOf(r.table) && !own.mayRead(r.module, r.table))
    .map((r) => r.module + ' reads ' + r.table + ' (owner ' + own.ownerOf(r.table) + ') in ' + r.file)));
  check("no module reads another module's table unless it is shared reference data or a declared read", undeclaredReads.length === 0, undeclaredReads);
  const staleReads: string[] = [];
  own.READS.forEach((d) => d.tables.split(' ').forEach((t) => {
    if (!reads.some((r) => r.module === d.module && r.table === t)) staleReads.push(d.module + ' -> ' + t);
  }));
  check('every declared read is still used (remove the ones that are not)', staleReads.length === 0, staleReads);
  check('every declared read states its reason and names tables of its owner',
    own.READS.every((d) => d.reason.length > 10 && d.module !== d.owner && d.tables.split(' ').every((t) => own.ownerOf(t) === d.owner)));
  check('shared reference data are owned tables', own.SHARED.every((t) => !!own.ownerOf(t)));
  check('a read of the model store and of the backups goes through their read functions',
    !reads.some((r) => (r.table === 'model_params' && r.module !== 'platform') || (r.table === 'sys_backups' && r.module !== 'backup' && r.module !== 'platform')),
    reads.filter((r) => r.table === 'model_params' || r.table === 'sys_backups').map((r) => r.module + ' ' + r.file));
  const pairs = new Set(reads.filter((r) => own.ownerOf(r.table) && own.ownerOf(r.table) !== r.module && own.SHARED.indexOf(r.table) < 0 && ['platform', 'backup'].indexOf(r.module) < 0)
    .map((r) => r.module + ' ' + r.table));
  console.log('     cross-module reads outside the reference data: ' + pairs.size + ' (module, table) pairs');

  try {
    const rows = await db.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'") as Array<{ t: string }>;
    const all = rows.map((r) => r.t);
    const noOwner = all.filter((t) => !own.ownerOf(t));
    check('every table of the database has an owner', noOwner.length === 0, noOwner);
    const gone = own.tables().filter((t) => all.indexOf(t) < 0);
    check('every owned table exists in the database', gone.length === 0, gone);
  } catch (e) {
    console.log('SKIP database not reachable: ' + (e as Error).message);
  }
  db.pool.end(() => undefined);
  console.log(fails ? '\n' + fails + ' FAILED' : '\nall ownership checks passed');
  process.exitCode = fails ? 1 : 0;
})();

export {}; // a module of its own, so its names do not clash with the other tests
