// Phase 4 ERP areas test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/erp_areas_test.ts [port]
// Covers the ten areas of SRS 3.3 - 3.13: every overview and register list, the role permissions of the new demo
// accounts, the stock ledger (no negative stock, adjustments need a reason), the MES order completion hook (materials
// issued from stock, machine logbook and engine hours, quality deviation), maintenance work orders with spare parts,
// inspections against a standard, acquisition decisions, the locked settled year and the management review exports.
// Safe to re-run on the demo database: it adds its own records and never deletes seeded ones.
import * as http from 'http';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);

interface Res<T = any> { status: number; body: T; type: string }

function call<T = any>(method: string, path: string, body?: unknown, token?: string): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method, headers }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        let j: any;
        try { j = JSON.parse(s); } catch (e) { j = s; }
        resolve({ status: res.statusCode || 0, body: j, type: String(res.headers['content-type'] || '') });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message as any, type: '' }));
    if (data) req.write(data);
    req.end();
  });
}

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 300)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
async function login(u: string): Promise<string> { return (await call('POST', '/auth/login', { username: u, password: '1234' })).body.token; }
function ymd(d: Date): string { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
const TODAY = ymd(new Date());
const TOMORROW = ymd(new Date(Date.now() + 86400000));

const AREAS = ['hr', 'tm', 'wm', 'sfm', 'fem', 'po', 'pm', 'qm', 'fi', 'mr'];

async function main(): Promise<void> {
  const admin = await login('admin');
  const director = await login('director');
  const store = await login('storekeeper');
  const accountant = await login('accountant');
  const qc = await login('qc_inspector');
  const hrOfficer = await login('hr_officer');
  const leader7 = await login('leader7');
  const wheatDiv = await login('wheat_div');
  const farmer = await login('farmer7_1');
  check('logins', admin && director && store && accountant && qc && hrOfficer && leader7 && wheatDiv && farmer);

  // ================================================================ every area answers
  console.log('-- overviews, metadata and registers');
  for (const a of AREAS) {
    const o = await call('GET', '/erp/' + a + '/overview', null, admin);
    check(a + ' overview', o.status === 200, o.body);
    const m = await call('GET', '/erp/' + a + '/meta', null, admin);
    check(a + ' register metadata', m.status === 200 && Object.keys(m.body.registers).length > 0, m.body);
    for (const reg of Object.keys(m.body.registers || {})) {
      const r = await call('GET', '/erp/' + a + '/r/' + reg + '?limit=5', null, admin);
      if (r.status !== 200 || !Array.isArray(r.body)) check(a + '/' + reg + ' list', false, r.body);
    }
  }

  // ================================================================ role permissions of the demo accounts
  console.log('-- permissions');
  const may = async (t: string, path: string) => (await call('GET', path, null, t)).status;
  check('storekeeper opens seed & materials', (await may(store, '/erp/sfm/overview')) === 200);
  check('storekeeper has no finance', (await may(store, '/erp/fi/overview')) === 403);
  check('accountant opens finance and review', (await may(accountant, '/erp/fi/overview')) === 200 && (await may(accountant, '/erp/mr/overview')) === 200);
  check('accountant has no labour data', (await may(accountant, '/erp/hr/overview')) === 403);
  check('QC inspector opens quality', (await may(qc, '/erp/qm/overview')) === 200);
  check('QC inspector has no equipment', (await may(qc, '/erp/fem/overview')) === 403);
  check('HR officer opens labour', (await may(hrOfficer, '/erp/hr/overview')) === 200);
  check('farmer has no ERP area', (await may(farmer, '/erp/sfm/overview')) === 403);

  // ================================================================ stock ledger
  console.log('-- stock ledger');
  const stock = (await call('GET', '/erp/sfm/stock', null, store)).body as Array<{ material_id: number; warehouse_id: number; name: string; qty: number }>;
  const urea = stock.find((s) => s.name === 'Urea' && s.qty > 20);
  check('urea in stock', urea, stock.length);
  if (urea) {
    const over = await call('POST', '/erp/sfm/moves', { kind: 'issue', material_id: urea.material_id, warehouse_id: urea.warehouse_id, qty: urea.qty + 1000 }, store);
    check('issue above the stock refused', over.status === 409, over.body);
    const adj = await call('POST', '/erp/sfm/moves', { kind: 'adjust', material_id: urea.material_id, warehouse_id: urea.warehouse_id, qty: -1 }, store);
    check('adjustment without a reason refused', adj.status === 400, adj.body);
    const tr = await call('POST', '/erp/sfm/moves', { kind: 'transfer', material_id: urea.material_id, warehouse_id: urea.warehouse_id, to_warehouse_id: urea.warehouse_id, qty: 1 }, store);
    check('transfer into the same store refused', tr.status === 400, tr.body);
    const rc = await call('POST', '/erp/sfm/moves', { kind: 'receipt', material_id: urea.material_id, warehouse_id: urea.warehouse_id, qty: 50, counterparty: 'Test supplier' }, store);
    const is = await call('POST', '/erp/sfm/moves', { kind: 'issue', material_id: urea.material_id, warehouse_id: urea.warehouse_id, qty: 50, department_id: 7 }, store);
    check('receipt and issue booked', rc.status === 200 && is.status === 200 && is.body.moves[0].move_no, [rc.body, is.body]);
    const after = ((await call('GET', '/erp/sfm/stock', null, store)).body as typeof stock).find((s) => s.material_id === urea.material_id && s.warehouse_id === urea.warehouse_id);
    check('stock unchanged after receipt + issue of the same quantity', after && Math.abs(after.qty - urea.qty) < 0.001, after);
    const neg = (await call('GET', '/erp/sfm/stock', null, store)).body as typeof stock;
    check('no negative stock anywhere', neg.every((s) => s.qty >= -0.0001), neg.filter((s) => s.qty < 0));
  }

  // ================================================================ MES order completion feeds SFM, FEM and QM
  console.log('-- MES order completion hook');
  const opt = (await call('GET', '/orders/options', null, leader7)).body;
  const machine = (opt.equipment as Array<{ id: number; status: string }>).find((e) => e.status !== 'repair');
  const farmerId = (await call('GET', '/auth/me', null, farmer)).body.user.id;
  const machineBefore = machine ? (await call('GET', '/erp/fem/equipment/' + machine.id + '/card', null, admin)).body : null;
  const o = await call('POST', '/orders', { category: 'fertilization', process: 'ERP hook test ' + Date.now(), department_id: 7, order_date: TOMORROW, planned_qty: 2, unit: 'ha',
    feature_code: 'ORCH', workers: [{ user_id: farmerId, planned_hours: 6 }], machines: machine ? [{ equipment_id: machine.id, planned_hours: 3 }] : [],
    materials: [{ material: 'Urea', unit: 'kg', planned_qty: 40, unit_price: 0.5 }] }, leader7);
  check('test order created', o.status === 200, o.body);
  if (o.status === 200) {
    const id = o.body.id;
    await call('POST', '/orders/' + id + '/submit', {}, leader7);
    await call('POST', '/orders/' + id + '/approve', { comment: 'ok' }, wheatDiv);
    await call('POST', '/orders/' + id + '/schedule', {}, leader7);
    await call('POST', '/orders/' + id + '/release', {}, leader7);
    const st = await call('POST', '/orders/' + id + '/start', {}, farmer);
    check('order running', st.body.status === 'running', st.body);
    const done = await call('POST', '/orders/' + id + '/complete', { actual_qty: 2, quality_result: 'rework', comment: 'Uneven spreading at the edges' }, leader7);
    check('order completed', done.status === 200 && done.body.status === 'completed', done.body);
    check('completion reports the ERP consequences', Array.isArray(done.body.erp_warnings) && done.body.erp_warnings.some((w: string) => /deviation/i.test(w)), done.body.erp_warnings);
    const moves = (await call('GET', '/erp/sfm/moves?ref_type=order&limit=2000', null, admin)).body as Array<{ ref_id: number; kind: string; qty: number; material_name: string }>;
    const issued = moves.filter((m) => m.ref_id === id);
    check('urea issued from stock for the order', issued.length > 0 && issued.every((m) => m.material_name === 'Urea') &&
      Math.abs(issued.reduce((a, m) => a + Math.abs(m.qty), 0) - 40) < 0.01, issued);
    if (machine) {
      const log = (await call('GET', '/erp/fem/r/log?order_id=' + id, null, admin)).body as Array<{ hours: number; equipment_id: number }>;
      check('machine hours written to the logbook', log.length === 1 && log[0].equipment_id === machine.id && log[0].hours > 0, log);
      const machineAfter = (await call('GET', '/erp/fem/equipment/' + machine.id + '/card', null, admin)).body;
      check('engine hours advanced', machineBefore && log.length && Math.abs(machineAfter.engine_hours - machineBefore.engine_hours - log[0].hours) < 0.01,
        [machineBefore && machineBefore.engine_hours, machineAfter.engine_hours]);
      check('logbook row from an order is locked', (await call('PUT', '/erp/fem/r/log/' + (log[0] as any).id, { hours: 1 }, admin)).status === 409);
    }
    const devs = ((await call('GET', '/erp/qm/r/deviations?limit=5000', null, admin)).body as Array<{ id: number; order_id: number | null; status: string }>)
      .filter((d) => d.order_id === id);
    check('rework opened a quality deviation', devs.length === 1 && devs[0].status === 'open', devs);
  }

  // ================================================================ maintenance work order with spare parts
  console.log('-- equipment maintenance');
  const due = (await call('GET', '/erp/fem/maintenance-due', null, admin)).body as Array<{ id: number; equipment_id: number; open_wo: string | null }>;
  const plan = due.find((p) => !p.open_wo);
  const filter = stock.find((s) => s.name === 'Oil filter' && s.qty >= 1);
  check('a maintenance task without an open work order', plan && filter);
  if (plan && filter) {
    const wo = await call('POST', '/erp/fem/plans/' + plan.id + '/work-order', {}, admin);
    check('work order opened from the plan', wo.status === 200 && /^WO-/.test(wo.body.wo_no), wo.body);
    check('second work order for the same task refused', (await call('POST', '/erp/fem/plans/' + plan.id + '/work-order', {}, admin)).status === 409);
    const list = (await call('GET', '/erp/fem/r/workorders?q=' + wo.body.wo_no, null, admin)).body as Array<{ id: number; wo_no: string }>;
    const w = list.find((x) => x.wo_no === wo.body.wo_no);
    if (w) {
      check('start', (await call('POST', '/erp/fem/workorders/' + w.id + '/start', {}, admin)).status === 200);
      check('completion needs findings', (await call('POST', '/erp/fem/workorders/' + w.id + '/complete', { labour_h: 1.5 }, admin)).status === 400);
      const c = await call('POST', '/erp/fem/workorders/' + w.id + '/complete', { labour_h: 1.5, findings: 'Filter changed, no leaks',
        parts: [{ material_id: filter.material_id, warehouse_id: filter.warehouse_id, qty: 1 }] }, admin);
      check('completed with a spare part', c.status === 200, c.body);
      const detail = (await call('GET', '/erp/fem/workorders/' + w.id, null, admin)).body;
      check('labour and parts costed', detail.status === 'done' && detail.labour_cost > 0 && detail.parts_cost > 0 && detail.parts.length === 1, detail);
      const pm = ((await call('GET', '/erp/fem/maintenance-due', null, admin)).body as typeof due).find((p) => p.id === plan.id) as any;
      check('plan reset by the completed work order', pm && pm.last_done_on && String(pm.last_done_on).slice(0, 10) === TODAY, pm);
    }
  }

  // ================================================================ acquisitions are decided by the management
  console.log('-- acquisitions');
  const acq = await call('POST', '/erp/fem/r/acquisitions', { equipment_type: 'Boom sprayer', qty: 1, est_unit_cost: 9000, requested_on: TODAY, justification: 'Test request' }, director);
  check('acquisition requested', acq.status === 200, acq.body);
  if (acq.status === 200) {
    check('own request cannot be decided', (await call('POST', '/erp/fem/acquisitions/' + acq.body.id + '/approve', {}, director)).status === 403);
    check('storekeeper cannot decide', [403].indexOf((await call('POST', '/erp/fem/acquisitions/' + acq.body.id + '/approve', {}, store)).status) >= 0);
    check('farm management rejects', (await call('POST', '/erp/fem/acquisitions/' + acq.body.id + '/reject', {}, admin)).status === 200);
    check('a decided request is locked', (await call('PUT', '/erp/fem/r/acquisitions/' + acq.body.id, { qty: 2 }, director)).status === 409);
  }

  // ================================================================ inspection against a standard
  console.log('-- quality');
  const stds = (await call('GET', '/erp/qm/standards-full', null, qc)).body as Array<{ id: number; subject_type: string; params: Array<{ param: string; unit: string; min_value: number | null; max_value: number | null }> }>;
  const std = stds.find((s) => s.subject_type === 'seed' && s.params.length > 0);
  const batch = ((await call('GET', '/erp/qm/meta', null, qc)).body.options.batches || [])[0];
  check('seed standard with limits and a batch', std && batch);
  if (std && batch) {
    const values = std.params.map((p) => ({ param: p.param, unit: p.unit, value: p.min_value !== null ? p.min_value - 1 : (p.max_value as number) + 1 }));
    check('every measured value is required', (await call('POST', '/erp/qm/inspections', { subject_type: 'seed', batch_id: batch.value, standard_id: std.id, values: values.slice(1) }, qc)).status === 400);
    const ins = await call('POST', '/erp/qm/inspections', { subject_type: 'seed', batch_id: batch.value, standard_id: std.id, values }, qc);
    check('values outside the limits fail the inspection', ins.status === 200 && ins.body.result === 'fail' && ins.body.values.every((v: { ok: number }) => !Number(v.ok)), ins.body);
    check('the failure raised a deviation', ins.body.deviations && ins.body.deviations.length === 1, ins.body.deviations);
    if (ins.body.deviations && ins.body.deviations.length) {
      const dv = ins.body.deviations[0];
      const cl = await call('POST', '/erp/qm/deviations/' + dv.id + '/close', {}, qc);
      check('deviation is not closed without its corrective actions / root cause', [400, 409].indexOf(cl.status) >= 0, cl.body);
    }
    check('failed seed cannot be certified', (await call('POST', '/erp/qm/certify', { batch_id: batch.value }, qc)).status === 409);
  }

  // ================================================================ forward trace for a recall (SFM, PM)
  console.log('-- forward trace (recall)');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const db: { query(sql: string, p?: unknown[]): Promise<any[]>; pool: { end(cb: () => void): void } } = require('../backend/core/db');
  try {
    const links = await db.query('SELECT id, parent_batch_id, supplier_id FROM sfm_seed_batches');
    const below = (roots: number[]) => { // every batch grown from the roots, worked out here from the parent links
      const all = new Set<number>(roots);
      let level = roots;
      while (level.length) {
        const parents = level;
        level = links.filter((x) => parents.indexOf(x.parent_batch_id) >= 0 && !all.has(x.id)).map((x) => x.id);
        level.forEach((x) => all.add(x));
      }
      return all;
    };
    // the batch with the most descendants (a breeder or foundation lot)
    const root = links.map((b) => ({ id: b.id as number, n: below([b.id]).size })).sort((x, y) => y.n - x.n)[0];
    const rc = await call('GET', '/erp/sfm/recall?batch_id=' + root.id, null, store);
    const want = below([root.id]);
    const got = new Set<number>((rc.body.batches || []).map((b: { id: number }) => b.id));
    check('recall: every later generation of the batch, and nothing else', rc.status === 200 && got.size === want.size && Array.from(want).every((x) => got.has(x)) &&
      rc.body.batches.length === got.size, { status: rc.status, want: want.size, got: got.size });
    check('recall: depth follows the parent links (source 0, each child one more than its parent)', rc.body.batches.every((b: any) => b.depth === 0 ? b.id === root.id :
      rc.body.batches.some((p: any) => p.id === b.parent_batch_id && p.depth === b.depth - 1)));
    const disp = await db.query('SELECT batch_id, customer, qty FROM pm_dispatches WHERE batch_id IN (?)', [Array.from(want)]);
    const kg = Math.round(disp.reduce((a, d) => a + Number(d.qty), 0) * 10) / 10;
    check('recall: every dispatch of those batches, totals by customer add up', rc.body.dispatches.length === disp.length && rc.body.totals.dispatched_kg === kg &&
      Math.abs(rc.body.customers.reduce((a: number, c: { qty_kg: number }) => a + c.qty_kg, 0) - kg) < 0.5 && rc.body.totals.customers === new Set(disp.map((d) => d.customer)).size,
    { dispatches: [rc.body.dispatches.length, disp.length], kg: [rc.body.totals.dispatched_kg, kg] });
    check('recall: stock still on hand = the stock of the listed batches', Math.abs(rc.body.totals.in_stock_kg -
      rc.body.batches.reduce((a: number, b: { stock_kg: number }) => a + Math.max(0, b.stock_kg), 0)) < 0.5, rc.body.totals);
    const viaPm = await call('GET', '/erp/pm/recall?batch_id=' + root.id, null, admin);
    check('recall: the same answer from production management', viaPm.status === 200 && JSON.stringify(viaPm.body.totals) === JSON.stringify(rc.body.totals));
    const sup = links.find((b) => b.supplier_id);
    if (sup) {
      const sr = await call('GET', '/erp/sfm/recall?supplier_id=' + sup.supplier_id, null, store);
      const sw = below(links.filter((b) => b.supplier_id === sup.supplier_id).map((b) => b.id));
      check('recall by supplier: every batch bought from it and all grown from them', sr.status === 200 && sr.body.source.kind === 'supplier' && sr.body.batches.length === sw.size, { got: sr.body.batches && sr.body.batches.length, want: sw.size });
    } else {
      check('recall by supplier: a bought batch exists in the data', false);
    }
    check('recall: no batch or supplier given → 400, unknown → 404', (await call('GET', '/erp/sfm/recall', null, store)).status === 400 &&
      (await call('GET', '/erp/sfm/recall?batch_id=999999', null, store)).status === 404 && (await call('GET', '/erp/sfm/recall?supplier_id=999999', null, store)).status === 404);
    check('recall: a farmer may not see it (403)', (await call('GET', '/erp/sfm/recall?batch_id=' + root.id, null, farmer)).status === 403);
  } finally {
    // the shared pool is ended at the end, after the test orders are removed
  }

  // ================================================================ stock and purchasing under concurrency (review fixes)
  console.log('-- stock and purchasing: requests at the same moment');
  const tag = 'TST-CC-' + String(Date.now()).slice(-7);
  const wh = (await db.query("SELECT id FROM sfm_warehouses ORDER BY id LIMIT 1"))[0].id;
  const supplier = (await db.query('SELECT id FROM sfm_suppliers ORDER BY id LIMIT 1'))[0].id;
  const mat = await call('POST', '/erp/sfm/r/materials', { code: tag, name: 'Concurrency test item ' + tag, category: 'supply', unit: 'pcs', unit_price: 1 }, admin);
  let poId = 0;
  try {
    check('a test item is created', mat.status === 200 && mat.body.id > 0, mat.body);
    const rc = await call('POST', '/erp/sfm/moves', { kind: 'receipt', material_id: mat.body.id, warehouse_id: wh, qty: 1, counterparty: 'test' }, store);
    check('one piece received', rc.status === 200, rc.body);
    const two = await Promise.all([1, 2].map(() => call('POST', '/erp/sfm/moves', { kind: 'issue', material_id: mat.body.id, warehouse_id: wh, qty: 1, counterparty: 'test' }, store)));
    const left = Number((await db.query('SELECT COALESCE(SUM(qty), 0) AS s FROM sfm_stock_moves WHERE material_id = ?', [mat.body.id]))[0].s);
    check('two issues of the last piece at once: one is taken, the other refused, stock stays 0', two.map((x) => x.status).sort().join() === '200,409' && left === 0,
      { statuses: two.map((x) => x.status), left });
    const nos = (await db.query('SELECT move_no FROM sfm_stock_moves WHERE material_id = ?', [mat.body.id])).map((r: { move_no: string }) => r.move_no);
    check('movement numbers stay unique', new Set(nos).size === nos.length, nos);
    check('a negative or non-numeric unit price is refused', (await call('POST', '/erp/sfm/moves', { kind: 'receipt', material_id: mat.body.id, warehouse_id: wh, qty: 1, unit_price: -5 }, store)).status === 400 &&
      (await call('POST', '/erp/sfm/moves', { kind: 'receipt', material_id: mat.body.id, warehouse_id: wh, qty: 'x' }, store)).status === 400);
    const settledYear = (await db.query('SELECT MAX(year) AS y FROM fi_settlements'))[0].y;
    if (settledYear) {
      const back = await call('POST', '/erp/sfm/moves', { kind: 'receipt', material_id: mat.body.id, warehouse_id: wh, qty: 1, date: settledYear + '-06-30', counterparty: 'test' }, store);
      check('a movement dated in a settled year is refused', back.status === 409 && /settled/.test(back.body.error), back.body);
    }
    const seed = (await db.query("SELECT s.material_id, s.warehouse_id FROM sfm_stock_moves s JOIN sfm_materials m ON m.id = s.material_id WHERE m.category = 'seed' " +
      'GROUP BY s.material_id, s.warehouse_id HAVING SUM(s.qty) > 1 LIMIT 1'))[0];
    if (seed) {
      const nb = await call('POST', '/erp/sfm/moves', { kind: 'issue', material_id: seed.material_id, warehouse_id: seed.warehouse_id, qty: 1, counterparty: 'test' }, store);
      check('seed held in batches does not leave without its batch', nb.status === 409 && /choose the batch/.test(nb.body.error), nb.body);
    }
    // a purchase order received twice at the same moment
    const po = await call('POST', '/erp/sfm/r/procurements', { supplier_id: supplier, order_date: TODAY, warehouse_id: wh, notes: tag }, store);
    poId = po.body.id;
    const withLines = await call('PUT', '/erp/sfm/procurements/' + poId + '/lines', { lines: [{ material_id: mat.body.id, qty: 10, unit_price: 1 }] }, store);
    await call('POST', '/erp/sfm/procurements/' + poId + '/order', {}, store);
    const line = withLines.body.lines[0].id;
    const recv = await Promise.all([1, 2].map(() => call('POST', '/erp/sfm/procurements/' + poId + '/receive', { lines: { [line]: 10 } }, store)));
    const got = Number((await db.query('SELECT received_qty FROM sfm_procurement_lines WHERE id = ?', [line]))[0].received_qty);
    check('a purchase order received twice at once is received once', recv.filter((x) => x.status === 200).length === 1 && recv.some((x) => [400, 409].indexOf(x.status) >= 0) && got === 10,
      { statuses: recv.map((x) => [x.status, x.body.error]), got });
    check('lines of an ordered purchase order cannot change', (await call('PUT', '/erp/sfm/procurements/' + poId + '/lines', { lines: [{ material_id: mat.body.id, qty: 1, unit_price: 1 }] }, store)).status === 409);
  } finally {
    // the test item, its movements, the purchase order and its cash book entry go
    if (poId) {
      await db.query("DELETE FROM fi_transactions WHERE ref_type = 'procurement' AND ref_id = ?", [poId]);
      await db.query('DELETE FROM sfm_procurement_lines WHERE procurement_id = ?', [poId]);
      await db.query('DELETE FROM sys_events WHERE type = ? AND ref_id = ?', ['erp.goods.received', poId]);
      await db.query('DELETE FROM sfm_procurements WHERE id = ?', [poId]);
    }
    if (mat.body && mat.body.id) {
      await db.query("DELETE FROM sys_events WHERE type = 'erp.stock.moved' AND ref_id IN (SELECT id FROM sfm_stock_moves WHERE material_id = ?)", [mat.body.id]);
      await db.query('DELETE FROM sfm_stock_moves WHERE material_id = ?', [mat.body.id]);
      await db.query('DELETE FROM sfm_materials WHERE id = ? AND code = ?', [mat.body.id, tag]);
    }
  }

  // ================================================================ finance: settlement lock
  console.log('-- finance');
  const fo = (await call('GET', '/erp/fi/overview', null, accountant)).body;
  const settled = fo.settled && fo.settled[0];
  check('a settled year exists', settled, fo.settled);
  if (settled) {
    const y = settled.year;
    check('settled year cannot be closed twice', (await call('POST', '/erp/fi/settlement/' + y + '/close', {}, accountant)).status === 409);
    const late = await call('POST', '/erp/fi/transactions', { kind: 'expense', category: 'overhead', amount: 10, date: y + '-12-30', description: 'Late entry' }, accountant);
    check('no posting into a settled year', late.status === 409, late.body);
  }
  const cur = new Date().getFullYear();
  const pv = (await call('GET', '/erp/fi/settlement/' + cur, null, accountant)).body;
  check('the running year cannot be closed', pv.closed === false && pv.blockers.some((b: string) => /not ended/.test(b)), pv);
  check('closing it is refused', (await call('POST', '/erp/fi/settlement/' + cur + '/close', {}, accountant)).status === 409);
  const tx = await call('POST', '/erp/fi/transactions', { kind: 'expense', category: 'overhead', amount: 12.5, date: TODAY, description: 'Test stationery' }, accountant);
  check('manual cash book entry', tx.status === 200 && /^EX-/.test(tx.body.tx_no), tx.body);
  check('manual entry needs a description', (await call('POST', '/erp/fi/transactions', { kind: 'expense', category: 'overhead', amount: 5, date: TODAY }, accountant)).status === 400);
  const c = (await call('GET', '/erp/fi/costs?year=' + cur, null, accountant)).body;
  check('production cost per tonne for both crops', c.crops.length === 2 && c.crops.every((x: { actual_cost_per_t: number }) => x.actual_cost_per_t > 0), c.crops);

  // ================================================================ labour
  console.log('-- labour');
  const thisMonth = TODAY.slice(0, 7);
  check('the running month cannot be settled', (await call('POST', '/erp/hr/pay/settle', { period: thisMonth }, hrOfficer)).status === 409);
  const pay = (await call('GET', '/erp/hr/pay?period=' + thisMonth, null, hrOfficer)).body;
  check('remuneration preview by work points', pay.lines.length > 0 && pay.lines.every((l: { amount: number; base_amount: number }) => l.base_amount >= 0), pay.lines.length);

  // ================================================================ management review
  console.log('-- management review');
  for (const s of ['production', 'labour', 'equipment', 'materials', 'water', 'finance', 'procurement', 'season', 'quality', 'technology']) {
    const a = await call('GET', '/erp/mr/analysis/' + s, null, accountant);
    if (a.status !== 200 || !Array.isArray(a.body.kpis) || !Array.isArray(a.body.tables)) check('analysis ' + s, false, a.body);
  }
  check('every analysis answers', true);
  check('unknown analysis refused', (await call('GET', '/erp/mr/analysis/magic', null, accountant)).status === 404);
  const csv = await call('GET', '/erp/mr/performance?format=csv', null, accountant);
  check('performance table as CSV', csv.status === 200 && /csv/.test(csv.type) && typeof csv.body === 'string' && csv.body.split('\n').length > 2, csv.type);
  const annual = (await call('GET', '/erp/mr/annual/' + (settled ? settled.year : cur - 1), null, accountant)).body;
  check('annual report of the settled year', annual.settlement && annual.settlement.closed && annual.performance.rows.length > 0, annual.settlement);

  // the test orders go, with the stock their completion issued and what they caused
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const cleanup: { testOrders(): Promise<number>; end(): void } = require('./cleanup');
  check('test orders removed with their records', (await cleanup.testOrders()) > 0);
  cleanup.end();
  console.log('\n' + (fails ? fails + ' FAILED' : 'ERP AREAS: ALL PASSED'));
  process.exitCode = fails ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
