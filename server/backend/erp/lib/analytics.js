// ERP / MES analytics on the farm records with the formulas of the Eagle reference (Eagle_ERP_MES_CPS_Mathematical_AI_
// Algorithms.pdf): inventory policy (§3), equipment reliability and OEE (§6, §9), statistical process control (§8),
// demand and power forecasting with rolling-origin validation (§2, §15), finance indicators (§5) and dispatching (§7).
// Read-only: results are proposals and indicators; nothing is posted or ordered here.
var db = require('../../core/db');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var fx = require('../../core/formulas');
var ops = fx.ops, st = fx.stats;

function r(v, n) { if (v === null || v === undefined || !isFinite(v)) return null; var f = Math.pow(10, n === undefined ? 2 : n); return Math.round(v * f) / f; }
function daysAgo(n) { return dates.ymd(dates.addDays(new Date(), -n)); }

// ------------------------------------------------------------------ §3 inventory policy
// Demand: stock issues of the last `days` days, in weekly buckets (sigma per day = weekly SD / sqrt 7). Lead time: order
// date to the first purchase receipt of each procurement (mean and SD per material, else per category, else the setting).
async function inventoryPolicy(days) {
  days = Math.max(60, Math.min(730, Number(days) || 365));
  var S = await settings.num('sfm.order_cost', 40), hold = await settings.num('sfm.holding_rate', 0.2);
  var service = await settings.num('sfm.service_level', 0.95), defaultLt = await settings.num('sfm.lead_time_days', 14);
  var z = ops.normInv(service);
  var mats = db.num(await db.query("SELECT m.id, m.code, m.name, m.category, m.unit, m.unit_price, m.min_stock, m.shelf_life_days, COALESCE(SUM(s.qty), 0) AS on_hand " +
    "FROM sfm_materials m LEFT JOIN sfm_stock_moves s ON s.material_id = m.id WHERE m.status = 'active' GROUP BY m.id ORDER BY m.category, m.code"),
  ['unit_price', 'min_stock', 'on_hand', 'shelf_life_days']);
  var issues = db.num(await db.query("SELECT material_id, FLOOR(DATEDIFF(CURDATE(), move_date) / 7) AS wk, -SUM(qty) AS q FROM sfm_stock_moves " +
    "WHERE kind = 'issue' AND move_date > CURDATE() - INTERVAL ? DAY GROUP BY material_id, wk", [days]), ['wk', 'q']);
  var weeks = Math.floor(days / 7), demand = {};
  issues.forEach(function (x) { var a = demand[x.material_id] = demand[x.material_id] || new Array(weeks).fill(0); if (x.wk < weeks) a[x.wk] += x.q; });
  var lts = db.num(await db.query("SELECT l.material_id, m.category, DATEDIFF(MIN(s.move_date), p.order_date) AS lt FROM sfm_procurements p " +
    "JOIN sfm_procurement_lines l ON l.procurement_id = p.id JOIN sfm_materials m ON m.id = l.material_id " +
    "JOIN sfm_stock_moves s ON s.ref_type = 'purchase' AND s.ref_id = p.id AND s.material_id = l.material_id GROUP BY p.id, l.material_id"), ['lt']);
  var ltBy = {}, ltCat = {};
  lts.forEach(function (x) { if (x.lt >= 0) { (ltBy[x.material_id] = ltBy[x.material_id] || []).push(x.lt); (ltCat[x.category] = ltCat[x.category] || []).push(x.lt); } });
  var onOrder = {};
  db.num(await db.query("SELECT l.material_id, SUM(l.qty - l.received_qty) AS q FROM sfm_procurement_lines l JOIN sfm_procurements p ON p.id = l.procurement_id " +
    "WHERE p.status IN ('ordered', 'partial') GROUP BY l.material_id"), ['q']).forEach(function (x) { onOrder[x.material_id] = Math.max(0, x.q); });
  var rows = mats.map(function (m) {
    var wk = demand[m.id] || new Array(weeks).fill(0);
    var muW = st.mean(wk), sdW = st.sd(wk) || 0;
    var mu = muW / 7, sigma = sdW / Math.sqrt(7);
    var ltList = ltBy[m.id] || ltCat[m.category] || [];
    var L = ltList.length ? st.mean(ltList) : defaultLt, sdL = ltList.length > 1 ? st.sd(ltList) : 0;
    var D = mu * 365, H = m.unit_price * hold;
    var ss = mu > 0 ? ops.safetyStock(z, sigma, L, mu, sdL) : 0;
    var rop = ops.reorderPoint(mu, L, ss);
    var q = mu > 0 ? ops.eoq(D, S, H) : null;
    var ip = ops.inventoryPosition(m.on_hand, onOrder[m.id] || 0, 0);
    var intermittent = wk.filter(function (v) { return v > 0; }).length < weeks / 3;
    return { id: m.id, code: m.code, name: m.name, category: m.category, unit: m.unit, unit_price: m.unit_price,
      on_hand: r(m.on_hand, 1), on_order: r(onOrder[m.id] || 0, 1), position: r(ip, 1), min_stock: m.min_stock,
      demand_per_day: r(mu, 2), demand_sd_day: r(sigma, 2), annual_demand: r(D, 0), cv_weekly: muW > 0 ? r(sdW / muW, 2) : null,
      intermittent: intermittent, croston_per_week: intermittent && muW > 0 ? r(ops.croston(wk.slice().reverse(), 0.2), 1) : null,
      lead_time_days: r(L, 1), lead_time_sd: r(sdL, 1), lead_time_basis: ltBy[m.id] ? 'material receipts' : ltCat[m.category] ? 'category receipts' : 'setting',
      safety_stock: r(Math.ceil(ss), 0), reorder_point: r(Math.ceil(rop), 0), eoq: r(q, 0), annual_cost_at_eoq: q ? r(ops.inventoryCost(D, S, H, q), 0) : null,
      value: r(m.on_hand * m.unit_price, 0), reorder_now: mu > 0 && ip <= rop,
      note: m.shelf_life_days && q && mu > 0 && q / mu > m.shelf_life_days ? 'EOQ covers ' + Math.round(q / mu) + ' days, longer than the ' + m.shelf_life_days + '-day shelf life: order smaller lots' : null };
  });
  var cls = ops.abcXyz(rows.map(function (x) { return { id: x.id, value: x.annual_demand * x.unit_price, cv: x.cv_weekly }; }));
  rows.forEach(function (x) { x.abc = cls[x.id].abc; x.xyz = cls[x.id].xyz; x.usage_value = r(x.annual_demand * x.unit_price, 0); });
  return { days: days, settings: { order_cost: S, holding_rate: hold, service_level: service, z: r(z, 3), default_lead_time_days: defaultLt },
    materials: rows, reorder: rows.filter(function (x) { return x.reorder_now; }).length,
    method: 'EOQ = sqrt(2DS/H); safety stock = z sqrt(L sigma^2 + mu^2 sd_L^2); reorder point = mu L + SS; ABC by usage value (80 / 95 %), XYZ by weekly CV (0.5 / 1.0); Croston-SBA for intermittent demand.' };
}

// ------------------------------------------------------------------ §9 reliability and §6 machine effectiveness
async function reliability(days) {
  days = Math.max(30, Math.min(1500, Number(days) || 365));
  var from = daysAgo(days);
  var horizon = await settings.num('fem.risk_horizon_h', 100);
  var eq = db.num(await db.query("SELECT e.id, e.equipment_no, e.designation, e.type, e.status, e.hourly_cost, e.engine_hours FROM equipment e WHERE e.status <> 'retired' ORDER BY e.type, e.id"),
    ['hourly_cost', 'engine_hours']);
  var logs = db.num(await db.query("SELECT equipment_id, DATE_FORMAT(log_date, '%Y-%m-%d') AS d, SUM(hours) AS h FROM fem_machine_log GROUP BY equipment_id, d ORDER BY d"), ['h']);
  var wos = db.num(await db.query("SELECT equipment_id, DATE_FORMAT(reported_on, '%Y-%m-%d') AS d, downtime_h, labour_cost + parts_cost AS cost FROM fem_work_orders " +
    "WHERE kind = 'repair' AND status = 'done' ORDER BY reported_on"), ['downtime_h', 'cost']);
  var planned = {};
  db.num(await db.query("SELECT m.equipment_id, SUM(m.planned_hours) AS p, SUM(m.actual_hours) AS a FROM mes_order_machines m JOIN mes_production_orders o ON o.id = m.order_id " +
    "WHERE o.status = 'completed' AND o.order_date >= ? AND m.planned_hours > 0 AND m.actual_hours > 0 GROUP BY m.equipment_id", [from]), ['p', 'a'])
    .forEach(function (x) { planned[x.equipment_id] = x; });
  var q = await db.one("SELECT COUNT(*) AS n, SUM(result = 'pass') AS ok FROM qm_inspections WHERE subject_type = 'process' AND inspected_on >= ?", [from]);
  var quality = Number(q.n) ? Number(q.ok) / Number(q.n) : null;
  var logBy = {}, woBy = {};
  logs.forEach(function (x) { (logBy[x.equipment_id] = logBy[x.equipment_id] || []).push(x); });
  wos.forEach(function (x) { (woBy[x.equipment_id] = woBy[x.equipment_id] || []).push(x); });
  // operating hours between failures (failure ages) for the Weibull fit per type; the time since the last failure is censored
  var lifeByType = {}, rows = [];
  eq.forEach(function (e) {
    var L = logBy[e.id] || [], W = woBy[e.id] || [];
    var hoursIn = st.sum(L.filter(function (x) { return x.d >= from; }).map(function (x) { return x.h; }));
    var Win = W.filter(function (x) { return x.d >= from; });
    var down = st.sum(Win.map(function (x) { return x.downtime_h; }));
    var a = ops.mtbf(hoursIn, Win.length), b = ops.mttr(down, Win.length);
    var ages = [], acc = 0, wi = 0;
    L.forEach(function (x) {
      while (wi < W.length && W[wi].d <= x.d) { if (acc > 0) ages.push({ t: acc, failed: true }); acc = 0; wi++; }
      acc += x.h;
    });
    var age = acc; // operating hours since the last repair (censored)
    if (age > 0) ages.push({ t: age, failed: false });
    (lifeByType[e.type] = lifeByType[e.type] || []).push.apply(lifeByType[e.type], ages);
    var pl = planned[e.id];
    var avail = hoursIn + down > 0 ? hoursIn / (hoursIn + down) : null;
    var perf = pl ? pl.p / pl.a : null;
    rows.push({ id: e.id, equipment_no: e.equipment_no, designation: e.designation, type: e.type, status: e.status, operating_h: r(hoursIn, 1), failures: Win.length,
      downtime_h: r(down, 1), mtbf_h: r(a, 1), mttr_h: r(b, 1), availability: r(ops.inherentAvailability(a, b), 3), hours_since_repair: r(age, 1),
      repair_cost: r(st.sum(Win.map(function (x) { return x.cost; })), 0), hourly_cost: e.hourly_cost,
      oee: { availability: r(avail, 3), performance: r(perf, 3), quality: r(quality, 3), oee: avail !== null && perf !== null && quality !== null ? r(avail * Math.min(perf, 1.5) * quality, 3) : null,
        performance_over_100: perf !== null && perf > 1 } });
  });
  var types = Object.keys(lifeByType).map(function (t) {
    var fit = ops.weibullFit(lifeByType[t]);
    return { type: t, failures: lifeByType[t].filter(function (x) { return x.failed; }).length, censored: lifeByType[t].filter(function (x) { return !x.failed; }).length,
      weibull: fit ? { beta: r(fit.beta, 2), eta_h: r(fit.eta, 0), r2: r(fit.r2, 3), hazard_trend: fit.hazard_trend } : null };
  });
  var fitBy = {}; types.forEach(function (t) { fitBy[t.type] = t.weibull; });
  rows.forEach(function (x) {
    var w = fitBy[x.type];
    var avgCost = x.failures ? x.repair_cost / x.failures : null;
    x.p_fail_next = w ? r(ops.weibullConditionalFailure(x.hours_since_repair || 0, horizon, w.beta, w.eta_h), 3) : null;
    x.expected_loss = w && avgCost !== null ? r(ops.expectedLoss(x.p_fail_next, avgCost + (x.mttr_h || 0) * x.hourly_cost), 0) : null;
  });
  rows.sort(function (a, b) { return (b.p_fail_next || 0) - (a.p_fail_next || 0); });
  return { days: days, horizon_h: horizon, equipment: rows, types: types,
    note: 'MTBF = operating hours / failures, MTTR = repair downtime / failures (repair work orders done); a machine with no failure has no MTBF (not infinite). ' +
      'Weibull by median ranks with censoring per machine type; failure risk is for the next ' + horizon + ' operating hours. OEE: availability = operating / (operating + repair) ' +
      'hours, performance = planned / actual hours of completed orders, quality = pass share of process inspections; the farm records no ideal cycle time per unit.' };
}

// ------------------------------------------------------------------ §8 statistical process control
async function spc() {
  var params = db.num(await db.query('SELECT p.standard_id, p.param, p.unit, p.min_value, p.max_value, s.code, s.title FROM qm_standard_params p JOIN qm_standards s ON s.id = p.standard_id ' +
    "WHERE s.status <> 'retired' ORDER BY s.code, p.id"), ['min_value', 'max_value']);
  var vals = db.num(await db.query("SELECT i.standard_id, v.param, v.value, DATE_FORMAT(i.inspected_on, '%Y-%m-%d') AS d, i.insp_no FROM qm_inspection_values v " +
    'JOIN qm_inspections i ON i.id = v.inspection_id ORDER BY i.inspected_on, i.id'), ['value']);
  var by = {};
  vals.forEach(function (v) { (by[v.standard_id + '|' + v.param] = by[v.standard_id + '|' + v.param] || []).push(v); });
  var out = params.map(function (p) {
    var pts = by[p.standard_id + '|' + p.param] || [];
    var x = pts.map(function (v) { return v.value; });
    var base = { standard: p.code, title: p.title, param: p.param, unit: p.unit, lsl: p.min_value, usl: p.max_value, n: x.length };
    if (x.length < 5) return Object.assign(base, { status: 'NOT_APPLICABLE', reason: 'fewer than 5 measurements' });
    var chart = ops.individualsChart(x);
    var s = st.sd(x), mu = st.mean(x);
    var outSpec = x.filter(function (v) { return (p.min_value !== null && v < p.min_value) || (p.max_value !== null && v > p.max_value); }).length;
    var cap = ops.capability(mu, chart.sigma, p.min_value, p.max_value);
    return Object.assign(base, { status: 'OK', mean: r(mu, 3), sd: r(s, 3), sigma_within: r(chart.sigma, 3), center: r(chart.center, 3), ucl: r(chart.ucl, 3), lcl: r(chart.lcl, 3),
      in_control: chart.in_control, signals: chart.signals.map(function (g) { return { rule: g.rule, value: g.value, date: pts[g.index].d, inspection: pts[g.index].insp_no }; }),
      cp: r(cap.cp, 2), cpk: r(cap.cpk, 2), out_of_spec: outSpec, dpmo: r(ops.dpmo(outSpec, x.length, 1), 0),
      capable: cap.cpk === null ? null : cap.cpk >= 1.33, last: pts.slice(-20).map(function (v) { return { date: v.d, value: v.value }; }) });
  });
  return { parameters: out, method: 'Individuals (I-MR) chart: sigma = mean moving range / 1.128, limits mean ± 3 sigma, rules: a point beyond 3 sigma, 8 in a row on one side. ' +
    'Cp, Cpk with the standard\'s limits (one-sided limit: Cpu or Cpl only); capability is meaningful only for a stable process. DPMO with one opportunity per measurement.' };
}

// ------------------------------------------------------------------ §2 forecasting with rolling-origin validation
var SERIES = {
  power: { label: 'Power consumption (kWh per week)', sql: "SELECT DATE_FORMAT(reading_date - INTERVAL WEEKDAY(reading_date) DAY, '%Y-%m-%d') AS p, SUM(kwh) AS v FROM power_consumption GROUP BY p ORDER BY p" },
  water: { label: 'Metered irrigation water (m³ per week)', sql: "SELECT DATE_FORMAT(reading_date - INTERVAL WEEKDAY(reading_date) DAY, '%Y-%m-%d') AS p, SUM(volume_m3) AS v FROM wm_consumption GROUP BY p ORDER BY p" },
  fuel: { stock: true, label: 'Diesel issued (L per week)', sql: "SELECT DATE_FORMAT(s.move_date - INTERVAL WEEKDAY(s.move_date) DAY, '%Y-%m-%d') AS p, -SUM(s.qty) AS v FROM sfm_stock_moves s JOIN sfm_materials m ON m.id = s.material_id " +
    "WHERE s.kind = 'issue' AND m.category = 'fuel' GROUP BY p ORDER BY p" },
  fertilizer: { stock: true, label: 'Fertiliser issued (kg per week)', sql: "SELECT DATE_FORMAT(s.move_date - INTERVAL WEEKDAY(s.move_date) DAY, '%Y-%m-%d') AS p, -SUM(s.qty) AS v FROM sfm_stock_moves s JOIN sfm_materials m ON m.id = s.material_id " +
    "WHERE s.kind = 'issue' AND m.category = 'fertilizer' GROUP BY p ORDER BY p" }
};
// toToday: a stock series runs to the current week (a week without issues used nothing); a metered series ends at its last reading
function fillWeeks(rows, toToday) {
  if (!rows.length) return [];
  var out = [], i = 0, now = new Date(), monday = dates.ymd(dates.addDays(now, -((now.getDay() + 6) % 7)));
  var end = toToday && monday > rows[rows.length - 1].p ? dates.ymd(dates.addDays(dates.parse(monday), -7)) : rows[rows.length - 1].p; // the current week is not complete
  for (var d = dates.parse(rows[0].p); dates.ymd(d) <= end; d = dates.addDays(d, 7)) {
    var k = dates.ymd(d);
    if (i < rows.length && rows[i].p === k) { out.push({ period: k, value: Number(rows[i].v) }); i++; } else out.push({ period: k, value: 0 }); // a week without records used nothing
  }
  return out;
}
async function forecast(key, horizon) {
  var def = SERIES[key];
  if (!def) return null;
  horizon = Math.max(1, Math.min(12, Number(horizon) || 4));
  var pts = fillWeeks(await db.query(def.sql), def.stock);
  var y = pts.map(function (p) { return p.value; });
  if (y.length < 8) return { series: key, label: def.label, history: pts, status: 'NOT_APPLICABLE', reason: 'fewer than 8 weeks of records' };
  var minTrain = Math.max(4, Math.floor(y.length / 2));
  var alpha = ops.bestAlpha(y.slice(0, minTrain)).alpha;
  var methods = {
    naive: function (h) { return h[h.length - 1]; },
    moving_average_4: function (h) { return ops.movingAverage(h, Math.min(4, h.length)); },
    ses: function (h) { return ops.ses(h, alpha).forecast; },
    holt: function (h) { var x = ops.holt(h, alpha, 0.1, 1); return x ? x.forecast[0] : null; },
    croston_sba: function (h) { return ops.croston(h, 0.2); },
    arima_110: function (h) { var x = ops.arima(h, 1, 1, 1); return x ? x.forecast[0] : null; }
  };
  var evals = Object.keys(methods).map(function (k) { return Object.assign({ method: k }, ops.rollingOrigin(y, minTrain, methods[k])); });
  evals.forEach(function (e) { ['mae', 'rmse', 'wape', 'bias'].forEach(function (k) { e[k] = r(e[k], 2); }); });
  var ranked = evals.filter(function (e) { return e.wape !== null; }).sort(function (a, b) { return a.wape - b.wape; });
  var best = ranked.length ? ranked[0].method : 'naive';
  // interval from the one-step errors of the best method (empirical 10 % / 90 % quantiles), and its coverage on the test points
  var errs = [], cover = [];
  for (var t = minTrain; t < y.length; t++) { var f = methods[best](y.slice(0, t)); if (f !== null && isFinite(f)) errs.push({ e: y[t] - f, f: f, y: y[t], t: t }); }
  var lo = st.quantile(errs.map(function (x) { return x.e; }), 0.1), hi = st.quantile(errs.map(function (x) { return x.e; }), 0.9);
  // honest coverage: each test point judged with the quantiles of the errors before it only
  for (var k = 5; k < errs.length; k++) {
    var prior = errs.slice(0, k).map(function (x) { return x.e; });
    cover.push(errs[k].y >= errs[k].f + st.quantile(prior, 0.1) && errs[k].y <= errs[k].f + st.quantile(prior, 0.9) ? 1 : 0);
  }
  var hist = y.slice(), fc = [];
  for (var s = 0; s < horizon; s++) {
    var v = Math.max(0, methods[best](hist));
    var last = dates.addDays(dates.parse(pts[pts.length - 1].period), 7 * (s + 1));
    fc.push({ period: dates.ymd(last), forecast: r(v, 1), low: r(Math.max(0, v + lo * Math.sqrt(s + 1)), 1), high: r(v + hi * Math.sqrt(s + 1), 1) });
    hist.push(v);
  }
  return { series: key, label: def.label, history: pts.slice(-52), weeks: y.length, test_points: y.length - minTrain, ses_alpha: alpha, evaluation: evals, best: best,
    forecast: fc, interval: '80 % (empirical 10-90 % one-step errors, widened by sqrt(h))' + (hi - lo < 1e-9 ? ': most one-step errors were zero (intermittent use), so the interval is not informative' : ''), interval_coverage: cover.length ? r(st.mean(cover), 2) : null,
    method: 'Rolling origin: each test week forecast from the earlier weeks only; methods ranked by WAPE; bias = mean(actual - forecast), positive = under-forecast.' };
}

// ------------------------------------------------------------------ §5 finance indicators
async function financeIndicators(year) {
  year = Number(year) || new Date().getFullYear();
  var COGS = ['labour', 'procurement', 'machinery', 'maintenance', 'water_power'];
  var rows = db.num(await db.query('SELECT kind, category, SUM(amount) AS a FROM fi_transactions WHERE YEAR(tx_date) = ? GROUP BY kind, category', [year]), ['a']);
  var income = st.sum(rows.filter(function (x) { return x.kind === 'income'; }).map(function (x) { return x.a; }));
  var sales = st.sum(rows.filter(function (x) { return x.kind === 'income' && /_sales$|^services$/.test(x.category); }).map(function (x) { return x.a; }));
  var cogs = st.sum(rows.filter(function (x) { return x.kind === 'expense' && COGS.indexOf(x.category) >= 0; }).map(function (x) { return x.a; }));
  var opex = st.sum(rows.filter(function (x) { return x.kind === 'expense' && COGS.indexOf(x.category) < 0; }).map(function (x) { return x.a; }));
  // stock value at the start and the end of the year (moves at their own prices)
  var v0 = await db.one('SELECT COALESCE(SUM(qty * unit_price), 0) AS v FROM sfm_stock_moves WHERE move_date < ?', [year + '-01-01']);
  var v1 = await db.one('SELECT COALESCE(SUM(qty * unit_price), 0) AS v FROM sfm_stock_moves WHERE move_date <= ?', [year + '-12-31']);
  var avgInv = (Number(v0.v) + Number(v1.v)) / 2;
  var turnover = ops.inventoryTurnover(cogs, avgInv);
  var gp = ops.grossProfit(sales, cogs);
  return { year: year, revenue: r(sales, 0), other_income: r(income - sales, 0), cogs: r(cogs, 0), gross_profit: r(gp, 0), gross_margin_pct: r(ops.grossMarginPct(sales, cogs), 1),
    operating_expenses: r(opex, 0), operating_result: r(income - cogs - opex, 0), average_inventory_value: r(avgInv, 0), inventory_turnover: r(turnover, 2),
    dio_days: r(ops.dio(365, turnover), 0), by_category: rows.map(function (x) { return { kind: x.kind, category: x.category, amount: r(x.a, 0) }; }),
    note: 'Revenue = sales and services; cost of goods sold = labour, procurement, machinery, maintenance, water and power; subsidies and other income are kept apart. ' +
      'The farm books single cash postings, not a double-entry journal, so the debit = credit check (formula G-5-JRN) applies to imported journals only. ' +
      'NPV, IRR, ROI and break-even are calculated per project with the formula registry (G-5-NPV, G-5-GP).' };
}

// ------------------------------------------------------------------ §7 dispatching rules on the open production orders
async function dispatchAnalysis(day) {
  day = dates.valid(day) ? day : dates.today();
  var orders = db.num(await db.query("SELECT o.id, o.order_no, o.process, o.status, o.priority, o.planned_start, o.planned_end, " +
    "COALESCE((SELECT SUM(m.planned_hours) FROM mes_order_machines m WHERE m.order_id = o.id), TIMESTAMPDIFF(MINUTE, o.planned_start, o.planned_end) / 60) AS p " +
    "FROM mes_production_orders o WHERE o.status IN ('approved', 'scheduled', 'ready', 'delayed', 'paused') AND DATE(o.planned_start) <= ? ORDER BY o.planned_start LIMIT 200", [day]), ['p', 'priority']);
  if (!orders.length) return { day: day, orders: 0, rules: [], note: 'no open orders up to this day' };
  var t0 = new Date(day + 'T00:00:00').getTime();
  var jobs = orders.map(function (o) {
    return { id: o.order_no, arrival: Math.max(0, (new Date(o.planned_start).getTime() - t0) / 3600000), p: Math.max(0.25, Number(o.p) || 1),
      due: (new Date(o.planned_end).getTime() - t0) / 3600000, weight: Number(o.priority) || 1 };
  });
  var rules = ['FIFO', 'SPT', 'EDD', 'CR'].map(function (rule) {
    var s = ops.dispatch(jobs, rule, 0);
    return { rule: rule, makespan_h: r(s.makespan, 1), weighted_tardiness_h: r(s.weighted_tardiness, 1), late: s.late, sequence: s.sequence.slice(0, 15).map(function (x) { return x.id; }) };
  });
  rules.sort(function (a, b) { return a.weighted_tardiness_h - b.weighted_tardiness_h || a.late - b.late; });
  return { day: day, orders: orders.length, rules: rules, best: rules[0].rule,
    note: 'One shared crew taken as a single resource: a comparison of the dispatching rules on the open orders (hours from the machine plan, due = planned end). ' +
      'Advisory: orders are released and assigned in MES as before.' };
}

module.exports = { inventoryPolicy: inventoryPolicy, reliability: reliability, spc: spc, forecast: forecast, SERIES: SERIES, financeIndicators: financeIndicators, dispatchAnalysis: dispatchAnalysis };
