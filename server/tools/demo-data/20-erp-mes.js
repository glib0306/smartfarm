// Virtual demonstration data: ERP registers and MES order details (run by server/tools/demo-data.js).
// Fills: pl_resource_lines (the submission snapshot the app stores, from the same planning functions), pm_distributions,
// mes_order_materials, mes_order_machines, edit_requests, technical_measures; adds history to fi_funding, mr_reviews,
// sfm_suppliers, qm_deviations / qm_actions, tm_plans / tm_projects / tm_results, wm_maintenance, wm_flood_records.
// Rows that the app would post onwards (cash book, stock moves, machine logbook) are only generated where that posting
// does not apply, so no other table needs changing: received funding is own funds, completed water maintenance by own
// staff costs nothing, completed orders only get unstocked materials (electricity) and no machines.
// Left as they are: the plan chain, pm_processing (each row posts two stock moves), fi_settlements (one per closed year).
'use strict';
var planning = require('../../backend/erp/lib/planning');

function r2(v) { return Math.round(Number(v) * 100) / 100; }
function r3(v) { return Math.round(Number(v) * 1000) / 1000; }
function num(rows, cols) { rows.forEach(function (r) { cols.forEach(function (c) { if (r[c] !== null && r[c] !== undefined) r[c] = Number(r[c]); }); }); return rows; }
function d10(v) { return v === null || v === undefined ? null : v instanceof Date ? v.getFullYear() + '-' + ('0' + (v.getMonth() + 1)).slice(-2) + '-' + ('0' + v.getDate()).slice(-2) : String(v).slice(0, 10); }
function pad4(n) { return ('000' + n).slice(-4); }

module.exports = async function (ctx) {
  var TODAY = ctx.TODAY;
  var NOW = ctx.NOW;

  // ================================================================== pl_resource_lines
  // Every stored plan has left the draft state (submitted, approved, superseded, closed), so the app shows the snapshot it
  // stored at submission: planning.resources() of the plan's crop lines with the plan's mechanisation ratio (pl.js, submit).
  var plans = await ctx.q("SELECT id, status, mech_ratio FROM pl_plans WHERE status NOT IN ('draft', 'rejected') ORDER BY id");
  var pctx = await planning.load();
  var resRows = [];
  for (var pi = 0; pi < plans.length; pi++) {
    var p = plans[pi];
    var stored = await ctx.q('SELECT COUNT(*) AS n FROM pl_resource_lines WHERE plan_id = ?', [p.id]);
    if (Number(stored[0].n)) continue;
    var lines = num(await ctx.q('SELECT * FROM pl_crop_lines WHERE plan_id = ? ORDER BY crop, field_id', [p.id]),
      ['area_ha', 'target_yield_t_ha', 'hist_yield_t_ha', 'suitability']).map(function (l) { return planning.finishLine(planning.computeLine(l, pctx)); });
    planning.resources(lines, pctx, Number(p.mech_ratio)).forEach(function (r) {
      resRows.push({ plan_id: p.id, resource_type: r.resource_type, item: r.item, month: r.month, quantity: r.quantity, unit: r.unit, cost: r.cost });
    });
  }
  await ctx.add('pl_resource_lines', resRows);

  // ================================================================== pm_distributions (harvest balance of the harvest year)
  var harvest = {};
  num(await ctx.q("SELECT crop, YEAR(harvest_date) AS y, SUM(net_kg) / 1000 AS t, MIN(harvest_date) AS first, MAX(harvest_date) AS last FROM pm_harvests " +
    "WHERE status <> 'rejected' GROUP BY crop, YEAR(harvest_date)"), ['t', 'y']).forEach(function (h) { harvest[h.crop + '|' + h.y] = { t: h.t, first: d10(h.first), last: d10(h.last) }; });
  var grainPrice = { rice: 420, wheat: 360 };
  num(await ctx.q("SELECT code, unit_price FROM sfm_materials WHERE code IN ('P-RICE', 'P-WHEAT')"), ['unit_price']).forEach(function (m) {
    grainPrice[m.code === 'P-RICE' ? 'rice' : 'wheat'] = m.unit_price;
  });
  var seedPrice = { rice: 1350, wheat: 1100 };
  num(await ctx.q("SELECT item, value FROM prices WHERE item IN ('rice_seed_t', 'wheat_seed_t')"), ['value']).forEach(function (x) { seedPrice[x.item.split('_')[0]] = x.value; });
  var dist = [];
  var used = {};
  function addDist(day, crop, year, cat, dept, hh, qty, value, notes) {
    var k = crop + '|' + year;
    var h = harvest[k];
    qty = r3(qty);
    if (!h || !(qty > 0) || day > TODAY || day < h.first) return;
    if ((used[k] || 0) + qty > h.t * 0.9) return; // never more than the harvest; some grain stays in store
    used[k] = (used[k] || 0) + qty;
    dist.push({ dist_date: day, crop: crop, harvest_year: year, category: cat, department_id: dept, household_id: hh, qty_t: qty, value: r2(value), notes: notes });
  }
  var divisions = { rice: 2, wheat: 3 };
  // deliveries and sales: the dispatches of this harvest's seed and grain, as recorded in PM
  var disp = num(await ctx.q("SELECT d.dispatch_no, d.dispatch_date, d.customer, d.purpose, d.qty, d.unit_price, m.unit, m.category, " +
    "COALESCE(c.crop, CASE m.code WHEN 'P-RICE' THEN 'rice' WHEN 'P-WHEAT' THEN 'wheat' END) AS crop FROM pm_dispatches d JOIN sfm_materials m ON m.id = d.material_id " +
    "LEFT JOIN cultivars c ON c.id = m.cultivar_id WHERE m.category = 'seed' OR m.code IN ('P-RICE', 'P-WHEAT') ORDER BY d.dispatch_date, d.id"), ['qty', 'unit_price']);
  disp.forEach(function (d) {
    var day = d10(d.dispatch_date);
    var year = Number(day.slice(0, 4));
    var h = harvest[d.crop + '|' + year];
    if (!d.crop || !h || day < h.first) return;
    var t = d.unit === 'kg' ? d.qty / 1000 : d.qty;
    var state = /^State /.test(d.customer);
    addDist(day, d.crop, year, state ? 'state_delivery' : 'other', divisions[d.crop], null, t, d.qty * d.unit_price,
      (state ? 'Delivery to the ' : 'Seed sold to ') + d.customer + ' (' + d.dispatch_no + ')');
  });
  var area = {};
  num(await ctx.q("SELECT crop, SUM(area_ha) AS a FROM fields WHERE status = 'active' GROUP BY crop"), ['a']).forEach(function (r) { area[r.crop] = r.a; });
  var households = num(await ctx.q('SELECT id, household_no, members FROM hr_households ORDER BY id'), ['members']);
  Object.keys(harvest).forEach(function (k) {
    var crop = k.split('|')[0], year = Number(k.split('|')[1]), h = harvest[k];
    var after = function (days) { var d = ctx.addDays(h.last, days); return d > TODAY ? TODAY : d; };
    // own seed for the next sowing (sowing norm x area plus 10 % reserve)
    var rate = crop === 'rice' ? 60 : 220;
    var seedDay = crop === 'wheat' ? year + '-09-' + ctx.pad(ctx.int(10, 20)) : after(ctx.int(18, 25));
    var seedT = (area[crop] || 0) * rate * 1.1 / 1000;
    addDist(seedDay, crop, year, 'seed_reserve', divisions[crop], null, seedT, seedT * seedPrice[crop],
      'Own seed for the ' + (crop === 'wheat' ? 'autumn ' + year : 'spring ' + (year + 1)) + ' sowing: ' + rate + ' kg/ha x ' + r2(area[crop] || 0) + ' ha + 10 %');
    // members' share in kind, by household (grain)
    var hhs = crop === 'rice' ? households : ctx.shuffle(households).slice(0, 8).sort(function (a, b) { return a.id - b.id; });
    var perHead = crop === 'rice' ? [0.15, 0.21] : [0.05, 0.08];
    var shareDay0 = after(crop === 'rice' ? 30 : 20);
    hhs.forEach(function (hh) {
      var q = Math.max(1, hh.members || 1) * ctx.num(perHead[0], perHead[1], 3);
      var day = ctx.addDays(shareDay0, ctx.int(0, 12));
      if (day > TODAY) day = TODAY;
      addDist(day, crop, year, 'members_share', null, hh.id, q, q * grainPrice[crop], 'Share in kind, ' + (hh.members || 1) + ' members');
    });
    // feed: screenings and small grain to the barn
    for (var f = 0; f < (crop === 'rice' ? 3 : 2); f++) {
      var ft = ctx.num(1.2, 2.6, 2);
      addDist(after(ctx.int(8, 50)), crop, year, 'feed', 9, null, ft, ft * grainPrice[crop] * 0.5, 'Screenings and small grain for the barn');
    }
    // reserve and expanded reproduction
    var rt = crop === 'rice' ? ctx.num(8, 11, 1) : ctx.num(5, 7, 1);
    addDist(after(ctx.int(10, 20)), crop, year, 'reserve', divisions[crop], null, rt, rt * grainPrice[crop], 'Farm grain reserve (emergency and next season)');
    var pt = ctx.num(2, 4, 1);
    addDist(after(ctx.int(12, 30)), crop, year, 'reproduction', 4, null, pt, pt * seedPrice[crop], 'Seed for the variety trials and the seed multiplication plots');
  });
  dist.sort(function (a, b) { return a.dist_date < b.dist_date ? -1 : a.dist_date > b.dist_date ? 1 : 0; });
  var maxNo = {};
  (await ctx.q("SELECT dist_no FROM pm_distributions")).forEach(function (r) { var y = r.dist_no.slice(3, 7); maxNo[y] = Math.max(maxNo[y] || 0, parseInt(r.dist_no.slice(8), 10)); });
  await ctx.add('pm_distributions', dist.map(function (d) {
    var y = d.dist_date.slice(0, 4);
    maxNo[y] = (maxNo[y] || 0) + 1;
    return Object.assign({ dist_no: 'DS-' + y + '-' + pad4(maxNo[y]) }, d);
  }));

  // ================================================================== MES orders: materials and machines
  // Daily orders (overwintering management of wheat) come from a norm without material and from 5-day plans with no
  // machine share, so the app gave them neither. The ad-hoc orders get what their work needs: stocked materials only
  // while the order is not completed (completion issues them from stock), electricity also for completed ones.
  var orders = num(await ctx.q('SELECT id, order_no, category, process, status, planned_qty, actual_qty, unit, order_date FROM mes_production_orders ORDER BY id'),
    ['planned_qty', 'actual_qty']);
  var have = {};
  (await ctx.q('SELECT DISTINCT order_id FROM mes_order_materials')).forEach(function (r) { have[r.order_id] = true; });
  var price = {};
  num(await ctx.q('SELECT name, unit_price FROM sfm_materials'), ['unit_price']).forEach(function (m) { price[m.name] = m.unit_price; });
  var kwh = Number(((await ctx.q("SELECT value FROM prices WHERE item = 'electricity_kwh'"))[0] || { value: 0.08 }).value);
  var mats = [];
  function mat(o, name, unit, qty, unitPrice) {
    var done = o.status === 'completed';
    mats.push({ order_id: o.id, material: name, unit: unit, planned_qty: r2(qty),
      actual_qty: done ? r2(qty * o.actual_qty / o.planned_qty) : 0, unit_price: unitPrice });
  }
  var machines = [];
  var eq = {};
  (await ctx.q("SELECT id, designation FROM equipment WHERE status <> 'repair'")).forEach(function (e) { eq[e.designation] = e.id; });
  var busy = {};
  (await ctx.q('SELECT order_id, equipment_id FROM mes_order_machines')).forEach(function (r) { busy[r.order_id + '|' + r.equipment_id] = true; });
  function mach(o, designation, hours) {
    var id = eq[designation];
    if (!id || busy[o.id + '|' + id] || o.status === 'completed' || o.status === 'cancelled') return;
    busy[o.id + '|' + id] = true;
    machines.push({ order_id: o.id, equipment_id: id, planned_hours: hours, actual_hours: 0 });
  }
  orders.forEach(function (o) {
    if (have[o.id] || o.status === 'cancelled') return;
    var p = o.process;
    var open = o.status !== 'completed';
    if (/Seedling tray sowing/.test(p)) {
      mat(o, 'Seedling trays', 'pcs', o.planned_qty, price['Seedling trays'] || 0.3);
      mat(o, 'Potting substrate', 'm3', o.planned_qty * 0.003, 22);
    } else if (/barn disinfection/.test(p)) {
      mat(o, 'Cattle concentrate', 'kg', 600, price['Cattle concentrate'] || 0.4);
      mat(o, 'Barn disinfectant', 'L', 40, 3.5);
      mach(o, 'Grain cart #1', 3);
    } else if (/Winter pruning/.test(p)) {
      mat(o, 'Pruning wound sealant', 'kg', o.planned_qty * 1.5, 6);
    } else if (/Mulberry pruning/.test(p)) {
      mat(o, 'Lime (whitewash)', 'kg', o.planned_qty * 50, 0.15);
    } else if (/heating check and film repair/.test(p)) {
      mat(o, 'Greenhouse film', 'm2', 120, 0.9);
      mat(o, 'Electricity', 'kWh', 140, kwh);
    } else if (/Seed lot cleaning and grading/.test(p)) {
      if (open) {
        mat(o, 'Seed bags', 'pcs', o.planned_qty * 25, price['Seed bags'] || 0.6);
        mach(o, 'Grain dryer #1', 8);
      }
      mat(o, 'Electricity', 'kWh', o.planned_qty * 15, kwh);
    } else if (/canal desilting/.test(p)) {
      if (open) {
        mat(o, 'Diesel', 'L', o.planned_qty * 60, price.Diesel || 1.1);
        mach(o, 'Tractor #2', 7);
        mach(o, 'Grain truck #3', 6);
      }
    }
  });
  await ctx.add('mes_order_materials', mats);
  await ctx.add('mes_order_machines', machines);

  // ================================================================== edit_requests (data editing rule, mes/lib/editRule.js)
  // Requests on daily reports and pest records stored on an earlier date. Applied requests carry the values the record holds
  // now (the change was applied); pending and rejected ones carry a change that is not in the record.
  var heads = { 5: 4, 6: 4, 7: 5, 8: 5 };
  var reqs = [];
  var reports = num(await ctx.q('SELECT id, department_id, report_date, plan_qty, exec_qty, created_by, created_at FROM daily_reports WHERE report_date < ? ORDER BY id', [TODAY]),
    ['plan_qty', 'exec_qty']);
  // half from the last week (mostly still waiting for ratification), half from earlier weeks (decided)
  var recentFrom = ctx.addDays(TODAY, -6);
  var pickReports = ctx.shuffle(reports.filter(function (r) { return d10(r.report_date) >= recentFrom; })).slice(0, 8)
    .concat(ctx.shuffle(reports.filter(function (r) { return d10(r.report_date) < recentFrom; })).slice(0, 8));
  pickReports.forEach(function (r) {
    var made = d10(r.created_at);
    var at = ctx.at(ctx.addDays(made, ctx.int(1, 3)), 8, 17);
    if (at > NOW) at = ctx.addMinutes(NOW, -ctx.int(30, 300));
    if (at.slice(0, 10) <= made) return;
    var owner = r.created_by;
    var head = heads[r.department_id] || 2;
    var byOwner = ctx.chance(0.7);
    var reqBy = byOwner ? owner : head;
    var age = ctx.daysBetween(at.slice(0, 10), TODAY);
    var status = age >= 4 ? (ctx.chance(0.75) ? 'applied' : 'rejected') : (ctx.chance(0.8) ? 'pending' : 'applied');
    var payload;
    if (status === 'applied') payload = { exec_qty: r.exec_qty };
    else {
      var delta = ctx.pick([-0.02, -0.01, 0.01, 0.02, 0.03]);
      var v = r2(Math.max(0, r.exec_qty + delta));
      if (v === r.exec_qty) v = r2(r.exec_qty + 0.01);
      payload = { exec_qty: v };
    }
    var oa = status === 'applied' ? 1 : reqBy === owner ? 1 : status === 'pending' && ctx.chance(0.3) ? 1 : 0;
    var ma = status === 'applied' ? 1 : status === 'pending' && reqBy !== owner && ctx.chance(0.5) ? 1 : 0;
    if (status === 'pending' && oa && ma) ma = 0;
    reqs.push({ table_name: 'daily_reports', record_id: r.id, payload: JSON.stringify(payload), requested_by: reqBy, owner_id: owner,
      owner_approved: oa, manager_approved: ma, status: status, created_at: at });
  });
  var pestRows = num(await ctx.q('SELECT p.id, p.individuals, p.damaged_area_m2, p.location_desc, p.created_by, p.created_at, f.department_id FROM pests p ' +
    'JOIN fields f ON f.id = p.field_id WHERE p.created_at < ? ORDER BY p.id', [TODAY]), ['individuals', 'damaged_area_m2']);
  ctx.shuffle(pestRows).slice(0, 6).forEach(function (p, i) {
    var made = d10(p.created_at);
    var at = ctx.at(ctx.addDays(made, ctx.int(1, 2)), 8, 17);
    if (at > NOW) at = ctx.addMinutes(NOW, -ctx.int(30, 300));
    if (at.slice(0, 10) <= made) return;
    var owner = p.created_by;
    var reqBy = i % 3 === 2 ? (heads[p.department_id] || 2) : owner;
    var status = ['applied', 'pending', 'applied', 'rejected', 'pending', 'applied'][i];
    var payload = status === 'applied'
      ? (i % 2 ? { individuals: p.individuals, damaged_area_m2: p.damaged_area_m2 } : { damaged_area_m2: p.damaged_area_m2 })
      : { individuals: p.individuals + ctx.int(10, 60), damaged_area_m2: r2(p.damaged_area_m2 * ctx.num(1.1, 1.4, 2)), location_desc: /centre/i.test(p.location_desc) ? p.location_desc + ' and N edge' : p.location_desc + ' and centre' };
    reqs.push({ table_name: 'pests', record_id: p.id, payload: JSON.stringify(payload), requested_by: reqBy, owner_id: owner,
      owner_approved: status === 'applied' || reqBy === owner ? 1 : 0, manager_approved: status === 'applied' ? 1 : 0, status: status, created_at: at });
  });
  reqs.sort(function (a, b) { return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0; });
  await ctx.add('edit_requests', reqs);

  // ================================================================== technical_measures (mes/routes/quality.js, measures/prepare)
  // The current draft: prepared this afternoon from the pests recorded in the last 30 days, with the app's formulas.
  var tmCount = Number((await ctx.q('SELECT COUNT(*) AS n FROM technical_measures'))[0].n);
  if (!tmCount) {
    var prepAt = TODAY + ' 16:' + ctx.pad(ctx.int(10, 40)) + ':' + ctx.pad(ctx.int(0, 59));
    var pr = await ctx.q('SELECT p.id, p.field_id, f.soil_no, f.area_ha, p.pest_name, c.control_measure, c.pesticide, c.dose_per_ha, c.dose_unit ' +
      'FROM pests p JOIN fields f ON f.id = p.field_id JOIN pest_catalog c ON c.name = p.pest_name ' +
      'WHERE p.occurred_on >= ? - INTERVAL 30 DAY AND p.created_at <= ? ORDER BY f.id', [TODAY, NOW]);
    await ctx.add('technical_measures', pr.map(function (r) {
      var a = Number(r.area_ha);
      return { pest_id: r.id, field_id: r.field_id, measure: r.soil_no + ' - ' + r.pest_name + ': ' + r.control_measure, labor_md: Number((a * 0.8).toFixed(2)),
        equipment: 'Boom sprayer', equipment_h: Number((a * 1.5).toFixed(2)), material: r.pesticide, material_qty: Number((a * Number(r.dose_per_ha)).toFixed(2)),
        material_unit: r.dose_unit, status: 'draft', created_at: prepAt };
    }));
  }

  // ================================================================== fi_funding
  // received: own funds only (outside funding received would be in the cash book); planned: any source
  await ctx.add('fi_funding', [
    [2025, 'own', 'Own funds for the spring campaign', 55000, '2025-03-01', '2025-03-01', 'received'],
    [2025, 'own', 'Own funds for the harvest and seed processing', 32000, '2025-08-20', '2025-08-22', 'received'],
    [2025, 'own', 'Own funds for machinery repair', 9500, '2025-11-15', '2025-11-17', 'received'],
    [2026, 'own', 'Own funds for the harvest and seed processing', 35000, '2026-08-20', '2026-08-24', 'received'],
    [2026, 'own', 'Own funds for winter machinery repair', 12000, '2026-11-10', '2026-11-12', 'received'],
    [2026, 'subsidy', 'Irrigation rehabilitation grant (first tranche)', 18000, '2026-12-28', null, 'planned'],
    [2027, 'own', 'Own funds for the spring campaign', 62000, '2027-03-01', null, 'planned'],
    [2027, 'loan', 'Seasonal credit for fertiliser', 32000, '2027-02-10', null, 'planned'],
    [2027, 'advance', 'Advance from the State Seed Agency', 22000, '2027-01-20', null, 'planned'],
    [2027, 'subsidy', 'Irrigation rehabilitation grant (second tranche)', 18000, '2027-06-30', null, 'planned']
  ].map(function (x) { return { year: x[0], source: x[1], purpose: x[2], amount: x[3], planned_date: x[4], received_date: x[5], status: x[6] }; }));

  // ================================================================== mr_reviews (MRV-YYYY-NNNN in date order per year)
  var reviews = [
    ['2025-01-24', 'annual', '2024-01-01', '2024-12-31', 'Annual review 2024', 'Plan fulfilled 96 %; wheat seed yield below plan on the acid fields; seed store humidity high in July.',
      'Lime the acid wheat fields; start the seed store humidity project; renew the seed treater.', 'approved', 2],
    ['2025-04-18', 'materials', '2025-01-01', '2025-04-15', 'Spring inputs and stock review 2025', 'Fertiliser and seed disinfectant delivered on time; urea bags caked in one delivery; diesel stock tight in April.',
      'Supplier rating lowered for the caked urea; diesel minimum stock raised to 4 000 L.', 'approved', 2],
    ['2025-06-27', 'labour', '2025-04-01', '2025-06-25', 'Transplanting season labour review 2025', 'Transplanting finished in 24 days; overtime in Rice Work Team 2; absence 3.1 %.',
      'Second transplanter crew for team 2; overtime cap of 10 h a week.', 'approved', 2],
    ['2025-07-30', 'season', '2025-06-01', '2025-07-25', 'Wheat harvest review 2025', 'Wheat harvested in 4 weeks; combine losses 2.9 %; two lots dried late after rain.',
      'Dryer shifts during rainy days; loss trays on every combine.', 'approved', 2],
    ['2025-09-05', 'water', '2025-05-01', '2025-08-31', 'Irrigation season review 2025', 'Water supply met 97 % of the paddy demand; pump P2 stopped 3 days; flood watch in July without damage.',
      'Spare motor for P2; dredge the main canal east before spring.', 'approved', 6],
    ['2025-10-24', 'equipment', '2025-01-01', '2025-10-20', 'Machinery availability review 2025', 'Availability 91 %; two combines over 12 years old caused 60 % of the harvest breakdowns.',
      'Request a crawler combine; winter overhaul plan for all combines.', 'approved', 6],
    ['2025-11-21', 'quality', '2025-07-01', '2025-11-15', 'Seed quality review 2025', 'Germination pass rate 96 %; one rice lot below purity after mixing in the dryer.',
      'Clean the dryer between varieties; purity check before bagging.', 'approved', 2],
    ['2025-12-19', 'finance', '2025-01-01', '2025-12-15', 'Year-end financial preview 2025', 'Income close to the budget; labour cost above budget in the harvest months.',
      'Prepare the settlement after the stocktaking; tighter overtime control in 2026.', 'approved', 54],
    ['2026-12-13', 'labour', '2026-11-01', '2026-12-12', 'Winter work and remuneration review', 'Draft: overwintering work of the wheat teams and the November remuneration.', null, 'draft', 2]
  ];
  var mrMax = {};
  (await ctx.q('SELECT review_no FROM mr_reviews')).forEach(function (r) { var y = r.review_no.slice(4, 8); mrMax[y] = Math.max(mrMax[y] || 0, parseInt(r.review_no.slice(9), 10)); });
  await ctx.add('mr_reviews', reviews.map(function (x) {
    var y = x[0].slice(0, 4);
    mrMax[y] = (mrMax[y] || 0) + 1;
    return { review_no: 'MRV-' + y + '-' + pad4(mrMax[y]), review_date: x[0], scope: x[1], period_from: x[2], period_to: x[3], title: x[4], findings: x[5], decisions: x[6], status: x[7], chaired_by: x[8] };
  }));

  // ================================================================== sfm_suppliers
  var codes = {};
  (await ctx.q('SELECT code FROM sfm_suppliers')).forEach(function (r) { codes[r.code] = true; });
  await ctx.add('sfm_suppliers', [
    ['SUP-FRT', 'Provincial Fertiliser Complex', 'fertilizer', 'Jo Chol', '0312-4782', 4, 'active'],
    ['SUP-CHM', 'Northern Chemical Works', 'pesticide', 'Ri Sun', '0313-2290', 3, 'active'],
    ['SUP-OIL', 'County Lubricants Depot', 'fuel, spare_part', 'Pak Song', '0312-2231', 4, 'active'],
    ['SUP-TRC', 'Tractor Works spare parts sales', 'spare_part', 'Kim Hyon', '0315-8810', 4, 'active'],
    ['SUP-BRG', 'Bearing and Belt Factory', 'spare_part', 'O Yong', '0314-3307', 3, 'active'],
    ['SUP-TYR', 'Provincial Tyre Repair Shop', 'spare_part', 'Han Gil', '0312-3395', 2, 'blocked'],
    ['SUP-BAG', 'Textile Mill No. 2 (sacks)', 'packaging', 'Choe Ok', '0312-5544', 4, 'active'],
    ['SUP-PPE', 'Labour Protection Supplies', 'supply', 'Yun Mi', '0311-4120', 5, 'active'],
    ['SUP-SRK', 'Sericulture Station', 'supply', 'Kang Hui', '0312-7015', 4, 'active'],
    ['SUP-LIV', 'District Livestock Farm', 'feed', 'Ryu Chol', '0312-6620', 3, 'active'],
    ['SUP-WSR', 'Wheat Research Institute', 'seed', 'Dr. Jang Il', '0311-1045', 5, 'active'],
    ['SUP-OLD', 'Former county supply cooperative', 'fertilizer, supply', 'Song Hak', '0312-4001', 1, 'blocked']
  ].filter(function (x) { return !codes[x[0]]; }).map(function (x) { return { code: x[0], name: x[1], category: x[2], contact: x[3], phone: x[4], rating: x[5], status: x[6] }; }));

  // ================================================================== qm_deviations and qm_actions
  var devs = [];
  // the rework result of a completed order opens a process deviation (erp/lib/erpHooks.js); the demonstration data has one such order
  var rework = await ctx.q("SELECT o.id, o.order_no, o.process, o.quality_result, o.completion_notes, DATE(o.actual_end) AS day, " +
    "(SELECT e.user_id FROM mes_order_events e WHERE e.order_id = o.id AND e.action = 'complete' ORDER BY e.id DESC LIMIT 1) AS by_user FROM mes_production_orders o " +
    "WHERE o.status = 'completed' AND o.quality_result IN ('rework', 'failed') AND NOT EXISTS (SELECT 1 FROM qm_deviations d WHERE d.order_id = o.id) ORDER BY o.id");
  rework.forEach(function (o) {
    devs.push({ found_on: d10(o.day), subject_type: 'process', order_id: o.id, description: ('Order ' + o.order_no + ' (' + o.process + ') completed with quality result ' + o.quality_result +
      (o.completion_notes ? ': ' + o.completion_notes : '')).slice(0, 255), severity: o.quality_result === 'failed' ? 'major' : 'minor', root_cause: null, status: 'open', raised_by: o.by_user || null,
    closed_on: null, actions: [] });
  });
  function dev(found, subject, desc, sev, cause, status, by, closed, actions) {
    devs.push({ found_on: found, subject_type: subject, order_id: null, description: desc, severity: sev, root_cause: cause, status: status, raised_by: by, closed_on: closed,
      actions: actions.map(function (a) { return { action: a[0], responsible_id: a[1], due_date: a[2], done_on: a[3], status: a[3] ? 'done' : 'planned', result: a[4] || null }; }) });
  }
  dev('2025-03-18', 'soil', 'Soil pH 5.1 on the wheat strips W-north (limit 5.5)', 'minor', 'Acid parent material; no lime for six years', 'closed', 56, '2025-04-30',
    [['Lime 2 t/ha before the autumn sowing; soil test again in spring', 56, '2025-04-25', '2025-04-22', 'Lime ordered and scheduled for September']]);
  dev('2025-04-11', 'material', 'Urea delivery caked in 18 of 120 bags', 'minor', 'Bags stored in the rain at the supplier depot', 'closed', 53, '2025-04-20',
    [['Caked bags returned to the supplier; credit note received', 53, '2025-04-18', '2025-04-17', 'Credit note for 18 bags']]);
  dev('2025-06-02', 'equipment', 'Rice transplanter #2 misses hills (planting gaps over 8 %)', 'minor', 'Worn picking forks', 'closed', 6, '2025-06-06',
    [['Replace the picking forks; test run on the nursery strip', 36, '2025-06-05', '2025-06-04', 'Gaps below 2 %']]);
  dev('2025-07-21', 'seed', 'Wheat seed lot moisture 14.8 % before bagging (limit 13 %)', 'major', 'Harvested after rain; dryer queue of two days', 'closed', 55, '2025-08-04',
    [['Lot dried again to 12.5 % and retested', 53, '2025-07-28', '2025-07-26', 'Moisture 12.4 %, germination 94 %'],
      ['Dryer shift plan for rainy harvest days', 6, '2025-08-04', '2025-08-02', 'Shift plan in TD-STORE']]);
  dev('2025-09-25', 'process', 'Harvest loss 3.5 % on a R-205 field (limit 3 %)', 'minor', 'Harvest five days late; shattering', 'closed', 6, '2025-10-10',
    [['Harvest order by maturity survey, not by field number', 4, '2025-10-08', '2025-10-06', 'Harvest sequence follows the survey']]);
  dev('2025-10-30', 'processing', 'Rice seed lot purity 97.6 % after drying (limit 98 %)', 'major', 'Dryer not cleaned between two varieties', 'closed', 55, '2025-11-20',
    [['Lot downgraded to grain', 53, '2025-11-05', '2025-11-04', 'Lot moved to the grain store'],
      ['Cleaning check-list for the dryers between varieties', 6, '2025-11-20', '2025-11-18', 'Check-list signed for each change of variety']]);
  dev('2025-12-08', 'storage', 'Rodent damage to seed bags in store bay 2', 'minor', 'Gap under the store door', 'closed', 53, '2025-12-19',
    [['Seal the door gap and set bait stations', 53, '2025-12-15', '2025-12-12', 'No new damage after a week']]);
  dev('2026-03-20', 'soil', 'Soil pH 5.3 on two wheat fields (limit 5.5)', 'minor', 'Lime effect wearing off after three seasons', 'closed', 56, '2026-04-10',
    [['Lime 1.5 t/ha after the wheat harvest', 56, '2026-04-10', '2026-04-08', 'Included in the autumn work plan']]);
  dev('2026-04-14', 'material', 'Seed disinfectant delivered with an expiry date in May', 'minor', 'Old stock sent by the supplier', 'closed', 53, '2026-04-21',
    [['Exchange for fresh stock', 53, '2026-04-20', '2026-04-19', 'Exchanged by the supplier']]);
  dev('2026-07-20', 'seed', 'Wheat seed lot moisture 13.6 % before bagging (limit 13 %)', 'minor', 'Bagged before the cooling period ended', 'closed', 55, '2026-07-28',
    [['Cool and retest the lot before bagging', 53, '2026-07-25', '2026-07-24', 'Moisture 12.8 %']]);
  dev('2026-10-19', 'equipment', 'Grain dryer #2 temperature controller reads 4 degrees low', 'major', 'Sensor drift', 'in_action', 6, null,
    [['Calibrate the sensor against a reference thermometer', 36, '2026-10-22', '2026-10-21', 'Offset corrected; drift returns after a day'],
      ['Replace the temperature sensor (part ordered)', 36, '2026-12-20', null]]);
  dev('2026-11-20', 'processing', 'Broken grain 2.6 % after the grader (limit 2 %)', 'minor', 'Grader drum speed set for wheat', 'closed', 55, '2026-11-27',
    [['Grader speed table per crop on the machine', 6, '2026-11-25', '2026-11-24', 'Broken grain 1.2 % in the next lot']]);
  dev('2026-11-24', 'storage', 'Seed store bay 3 temperature above 20 °C on sunny days', 'minor', null, 'in_action', 53, null,
    [['Shade the south windows of bay 3', 53, '2026-12-18', null]]);
  dev('2026-12-09', 'product', 'Milled rice for the staff shop: broken kernels 17 % (limit 15 %)', 'minor', null, 'open', 55, null, []);
  devs.sort(function (a, b) { return a.found_on < b.found_on ? -1 : a.found_on > b.found_on ? 1 : 0; });
  var devMax = {};
  (await ctx.q('SELECT dev_no FROM qm_deviations')).forEach(function (r) { var y = r.dev_no.slice(4, 8); devMax[y] = Math.max(devMax[y] || 0, parseInt(r.dev_no.slice(9), 10)); });
  var devRows = await ctx.add('qm_deviations', devs.map(function (d) {
    var y = d.found_on.slice(0, 4);
    devMax[y] = (devMax[y] || 0) + 1;
    return { dev_no: 'DEV-' + y + '-' + pad4(devMax[y]), found_on: d.found_on, subject_type: d.subject_type, inspection_id: null, order_id: d.order_id, batch_id: null,
      description: d.description, severity: d.severity, root_cause: d.root_cause, status: d.status, raised_by: d.raised_by, closed_on: d.closed_on };
  }));
  var acts = [];
  devRows.forEach(function (row, i) {
    devs[i].actions.forEach(function (a) { acts.push({ deviation_id: row.id, action: a.action, responsible_id: a.responsible_id, due_date: a.due_date, done_on: a.done_on, status: a.status, result: a.result }); });
  });
  await ctx.add('qm_actions', acts);

  // ================================================================== technology: plans, projects, results
  var tmPlans = [
    ['Annual technology plan 2023', 'annual', 2023, '2023-01-01', '2023-12-31', 30000, 'completed', 6, 'Seed treater renewal; roguing training for all crop teams; first trials of R-310'],
    ['Annual technology plan 2024', 'annual', 2024, '2024-01-01', '2024-12-31', 36000, 'completed', 6, 'Wheat variety trial W-23 against W-11; seed store sensors; combine settings survey'],
    ['Annual technology plan 2025', 'annual', 2025, '2025-01-01', '2025-12-31', 38000, 'completed', 6, 'Seed dressing trial for wheat; R-310 spacing; liming of acid wheat fields'],
    ['Seed processing line modernisation, phase 1', 'phased', 2026, '2026-04-01', '2027-03-31', 26000, 'active', 6, 'Second grader with a drum speed control; dust extraction; bag weighing at the line'],
    ['Seed processing line modernisation, phase 2', 'phased', 2027, '2027-04-01', '2028-03-31', 34000, 'draft', 6, 'Colour sorter for rice seed; automatic bagging']
  ];
  var stpMax = {};
  (await ctx.q('SELECT plan_no FROM tm_plans')).forEach(function (r) { var y = r.plan_no.slice(4, 8); stpMax[y] = Math.max(stpMax[y] || 0, parseInt(r.plan_no.slice(9), 10)); });
  var planRows = await ctx.add('tm_plans', tmPlans.map(function (x) {
    var y = x[3].slice(0, 4);
    stpMax[y] = (stpMax[y] || 0) + 1;
    return { plan_no: 'STP-' + y + '-' + pad4(stpMax[y]), title: x[0], plan_type: x[1], year: x[2], period_start: x[3], period_end: x[4], budget: x[5], status: x[6], owner_id: x[7], objectives: x[8] };
  }));
  var planId = {};
  (await ctx.q('SELECT id, plan_no, title FROM tm_plans')).forEach(function (r) { planId[r.plan_no] = r.id; });
  planRows.forEach(function (r) { planId[r.title] = r.id; });
  var fieldId = {};
  (await ctx.q('SELECT id, soil_no, crop FROM fields ORDER BY id')).forEach(function (f) { fieldId[f.crop] = fieldId[f.crop] || []; fieldId[f.crop].push(f.id); });
  var pcodes = {};
  (await ctx.q('SELECT code FROM tm_projects')).forEach(function (r) { pcodes[r.code] = true; });
  var st = 'STP-2024-0001';
  var projects = [
    ['RP-07', 'Roguing training and purity control for seed rice', 'Annual technology plan 2023', 'seed_production', 4, '2023-03-01', '2023-10-31', 5000, 4700, 'completed', null, 'Train every rice team in roguing; measure off-type plants before and after'],
    ['RP-08', 'Seed treater renewal and dosing check', 'Annual technology plan 2023', 'machinery', 6, '2023-02-01', '2023-06-30', 9000, 9350, 'completed', null, 'Replace the seed treater; check the dose per kg seed'],
    ['RP-09', 'Winter wheat W-23 against W-11', 'Annual technology plan 2024', 'cultivation', 5, '2023-09-15', '2024-07-31', 7000, 6600, 'completed', fieldId.wheat ? fieldId.wheat[2] : null, 'Yield, winter hardiness and rust resistance of W-23 on two soils'],
    ['RP-10', 'Seed store temperature and humidity sensors', 'Annual technology plan 2024', 'seed_storage', 55, '2024-03-01', '2024-12-15', 11000, 10400, 'completed', null, 'Sensors in all seed store bays; alarm above 65 % relative humidity'],
    ['RP-11', 'Combine settings survey', 'Annual technology plan 2024', 'machinery', 6, '2024-06-01', '2024-10-31', 4000, 3900, 'completed', null, 'Measure losses per combine and variety; list the best settings'],
    ['RP-12', 'Liming of acid wheat fields', 'Annual technology plan 2025', 'cultivation', 56, '2025-03-01', '2026-07-31', 8000, 7600, 'completed', fieldId.wheat ? fieldId.wheat[5] : null, 'Lime rate and wheat yield on fields below pH 5.5'],
    ['RP-13', 'Biological control of the rice stem borer', st, 'pest_control', 56, '2025-05-01', '2027-09-30', 14000, 6900, 'active', fieldId.rice ? fieldId.rice[10] : null, 'Pheromone traps and Trichogramma releases against chemical control'],
    ['RP-14', 'Second grader with drum speed control', 'Seed processing line modernisation, phase 1', 'seed_production', 6, '2026-04-01', '2027-03-31', 16000, 10200, 'active', null, 'Install and run in the second grader; broken grain below 1.5 %'],
    ['RP-15', 'Dust extraction at the seed processing line', 'Seed processing line modernisation, phase 1', 'other', 53, '2026-06-01', '2027-02-28', 10000, 2100, 'active', null, 'Dust below the workplace limit at the cleaner and the grader'],
    ['RP-16', 'Spring wheat W-37 for seed multiplication', 'STP-2026-0001', 'seed_production', 5, '2026-02-15', '2026-09-30', 6000, 1400, 'suspended', null, 'Suspended: the State Seed Agency cancelled the W-37 order for 2027'],
    ['RP-17', 'Colour sorter trial for rice seed', 'Seed processing line modernisation, phase 2', 'seed_inspection', 55, '2027-05-01', '2027-12-31', 20000, 0, 'proposed', null, 'Purity gain and seed losses of a colour sorter on three varieties'],
    ['RP-18', 'Water-saving furrow irrigation for wheat', 'STP-2027-0001', 'water', 6, '2027-03-01', '2027-07-31', 7000, 0, 'proposed', fieldId.wheat ? fieldId.wheat[8] : null, 'Furrow irrigation against flooding of the strips; water use and yield']
  ];
  var projRows = await ctx.add('tm_projects', projects.filter(function (x) { return !pcodes[x[0]]; }).map(function (x) {
    var start = x[5], end = x[6];
    var prog;
    if (x[9] === 'completed') prog = 100;
    else if (x[9] === 'proposed') prog = 0;
    else {
      var total = ctx.daysBetween(start, end), gone = Math.max(0, Math.min(total, ctx.daysBetween(start, TODAY)));
      prog = Math.round(Math.max(0, gone / total * 100 - ctx.int(0, 10)));
      if (x[9] === 'suspended') prog = 20;
    }
    return { code: x[0], title: x[1], plan_id: planId[x[2]] || null, area: x[3], leader_id: x[4], start_date: start, end_date: end, budget: x[7], spent: x[8],
      progress_pct: prog, status: x[9], field_id: x[10], objectives: x[11] };
  }));
  var projId = {};
  (await ctx.q('SELECT id, code FROM tm_projects')).forEach(function (r) { projId[r.code] = r.id; });
  var docId = {};
  (await ctx.q("SELECT id, code FROM tm_documents WHERE status <> 'withdrawn'")).forEach(function (r) { docId[r.code] = r.id; });
  var results = [
    ['RP-07', '2023-09-20', 'Roguing twice cut off-type plants from 0.4 % to 0.08 %', 'finding', 1, 0, null, 'Two roguing passes, at heading and before harvest'],
    ['RP-07', '2023-11-15', 'Roguing procedure for all seed fields', 'technique', 1, 38.5, 'TD-SEED-PR', null],
    ['RP-07', '2023-12-10', 'Training material on roguing', 'publication', 1, 0, 'TD-TRN-ROG', null],
    ['RP-08', '2023-06-25', 'New treater keeps the dose within 3 %', 'finding', 1, 0, null, null],
    ['RP-09', '2024-07-25', 'W-23 yields 6 % more than W-11 on loam, equal on clay', 'finding', 1, 0, null, 'Two seasons on two soils; rust score lower for W-23'],
    ['RP-09', '2024-08-30', 'W-23 adopted on the loam wheat fields', 'technique', 1, 24.0, 'TD-CULT-W', null],
    ['RP-10', '2024-12-10', 'Store climate alarm and ventilation rule', 'technique', 1, 0, 'TD-STORE', null],
    ['RP-11', '2024-11-05', 'Losses up to 3.8 % with factory settings; 2.1 % with adjusted sieves', 'finding', 0, 0, null, null],
    ['RP-12', '2025-11-30', 'Lime 2 t/ha raised pH from 5.1 to 5.9 in one season', 'finding', 1, 0, null, null],
    ['RP-12', '2026-07-30', 'Liming raised wheat seed yield 9 % on acid fields', 'finding', 1, 11.5, null, 'Adopted on the acid wheat fields after the 2026 harvest'],
    ['RP-13', '2026-10-05', 'Trichogramma halved stem borer damage on the trial field', 'finding', 0, 0, null, 'One season; repeated in 2027 before adoption'],
    ['RP-14', '2026-11-28', 'Drum speed table per crop for the graders', 'technique', 1, 0, null, null],
    ['RP-05', '2026-11-20', 'R-310: N split 40-40-20 gives the best seed yield', 'finding', 0, 0, null, null],
    ['RP-01', '2026-12-02', 'Paper: AWD irrigation in seed rice production', 'publication', 0, 0, null, null]
  ];
  await ctx.add('tm_results', results.filter(function (x) { return projId[x[0]] && x[1] <= TODAY; }).map(function (x) {
    return { project_id: projId[x[0]], result_date: x[1], title: x[2], result_type: x[3], description: x[7], adopted: x[4], adoption_area_ha: x[4] ? x[5] : 0,
      document_id: x[6] ? docId[x[6]] || null : null };
  }));
  void projRows;

  // ================================================================== water: maintenance and flood records
  // completed maintenance by the irrigation team's own staff costs nothing (a cost would be posted in the cash book)
  var maint = [
    ['canal', 'Main canal east', 'inspection', '2025-02-20', '2025-02-21', 0, 'done', 'Own staff: silt depth measured every 200 m'],
    ['pump', 'Pump P1 (reservoir intake)', 'inspection', '2025-03-10', '2025-03-10', 0, 'done', 'Own staff: insulation and vibration checked'],
    ['pump', 'Pump P2 (east intake)', 'inspection', '2025-03-11', '2025-03-12', 0, 'done', 'Own staff: bearing noise noted'],
    ['facility', 'Reservoir outlet sluice', 'cleaning', '2025-04-02', '2025-04-03', 0, 'done', 'Own staff: trash rack cleared'],
    ['facility', 'River dyke east', 'inspection', '2025-06-10', '2025-06-10', 0, 'done', 'Own staff: before the rainy season'],
    ['facility', 'Paddy canal division gate', 'cleaning', '2025-10-20', '2025-10-21', 0, 'done', 'Own staff'],
    ['facility', 'River dyke east', 'inspection', '2026-06-08', '2026-06-09', 0, 'done', 'Own staff: two rabbit burrows filled'],
    ['facility', 'Central drain outlet', 'cleaning', '2026-07-18', '2026-07-18', 0, 'done', 'Own staff: after the July flood watch'],
    ['source', 'Reservoir pond', 'inspection', '2026-10-05', '2026-10-06', 0, 'done', 'Own staff: embankment and spillway'],
    ['pump', 'Pump P2 (east intake)', 'inspection', '2026-11-19', '2026-11-19', 0, 'done', 'Own staff'],
    ['facility', 'East main canal head gate', 'repair', '2027-01-15', null, 1200, 'planned', 'Gate seals and spindle'],
    ['canal', 'Main canal east', 'dredging', '2027-02-20', null, 2100, 'planned', 'Section 4 to the paddy division gate'],
    ['pump', 'Booster B1 (wheat strips)', 'inspection', '2027-03-05', null, 150, 'planned', null],
    ['facility', 'Reservoir level sensor', 'inspection', '2027-03-10', null, 80, 'planned', 'Calibration against the staff gauge'],
    ['source', 'Deep well 1 (greenhouses)', 'cleaning', '2027-04-05', null, 700, 'planned', null],
    ['facility', 'River dyke east', 'inspection', '2027-06-01', null, 0, 'planned', 'Before the rainy season']
  ];
  await ctx.add('wm_maintenance', maint.map(function (x) {
    return { asset_kind: x[0], asset_name: x[1], kind: x[2], planned_date: x[3], done_date: x[4], cost: x[5], status: x[6], notes: x[7] };
  }));
  // risk as the register computes it: at or above the warning level high, from 85 % medium, else low
  var flood = [];
  function fl(day, loc, lvl, warn, rain, measures) {
    var risk = lvl >= warn ? 'high' : lvl >= warn * 0.85 ? 'medium' : 'low';
    flood.push({ record_date: day, location: loc, water_level_m: lvl, warning_level_m: warn, rainfall_mm: rain,
      risk: risk, measures: risk === 'high' ? measures || 'Sluices closed; dyke patrol day and night; drainage pumps on' : risk === 'medium' ? measures || 'Dyke patrol twice a day; drains cleared' : null });
  }
  var g = 'East river gauge';
  fl('2025-06-25', g, 1.9, 3.3, 28); fl('2025-07-05', g, 2.5, 3.3, 61); fl('2025-07-12', g, 2.95, 3.3, 104); fl('2025-07-18', g, 3.38, 3.3, 131,
    'Sluices closed; sandbags at the low dyke section; pump P2 on drainage'); fl('2025-07-21', g, 2.9, 3.3, 15); fl('2025-08-02', g, 2.3, 3.3, 22);
  fl('2025-08-16', g, 2.85, 3.3, 77); fl('2025-08-28', g, 2.0, 3.3, 9); fl('2025-09-10', g, 1.7, 3.3, 4);
  var r = 'Reservoir pond spillway';
  fl('2025-07-18', r, 3.6, 4.2, 131, 'Outlet sluice opened to lower the pond'); fl('2025-08-16', r, 3.3, 4.2, 77);
  fl('2026-07-09', r, 3.4, 4.2, 82); fl('2026-07-14', r, 3.95, 4.2, 146, 'Outlet sluice opened two turns; spillway cleared'); fl('2026-07-16', r, 3.7, 4.2, 20, 'Outlet sluice kept open');
  fl('2026-08-12', r, 3.5, 4.2, 95, 'Outlet sluice opened one turn'); fl('2026-08-20', r, 3.1, 4.2, 12);
  var c = 'Central drain outlet';
  fl('2026-07-14', c, 1.25, 1.2, 146, 'Flap gate closed against the river; drainage pump on'); fl('2026-07-16', c, 1.05, 1.2, 20, 'Drainage pump on until the river falls');
  fl('2026-08-12', c, 0.95, 1.2, 95); fl('2026-10-08', g, 1.6, 3.3, 18);
  flood.sort(function (a, b) { return a.record_date < b.record_date ? -1 : a.record_date > b.record_date ? 1 : 0; });
  await ctx.add('wm_flood_records', flood);
};
