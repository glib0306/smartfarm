// ERP planning calculations (SRS 3.2): crop suitability, planned and expected yield, seed production and seed
// requirement, comparison with history, and resource requirements by month (labour, machinery, materials, water,
// funding). Pure functions over rows read by load(); the API in server/routes/erp/pl.js stores and approves plans.
var db = require('../../core/db');
var priceList = require('../../core/prices');
var settings = require('../../core/settings');

var MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function r2(v) { return Math.round(Number(v) * 100) / 100; }
function r1(v) { return Math.round(Number(v) * 10) / 10; }

// --------------------------------------------------------------------------------------------- suitability
// PL-003 / PL-004: how well a field suits a variety: land grade, soil acidity against the variety's pH range,
// and water regime (rice needs a bunded paddy; wheat on a paddy risks waterlogging).
function suitability(field, cultivar) {
  var grade = 1 - 0.06 * ((Number(field.grade) || 3) - 1);
  var ph = Number(field.ph);
  var lo = Number(cultivar.ph_min);
  var hi = Number(cultivar.ph_max);
  var off = isFinite(ph) ? (ph < lo ? lo - ph : ph > hi ? ph - hi : 0) : 0;
  var acidity = Math.max(0.5, 1 - 0.15 * off);
  var water = cultivar.crop === 'rice' ? (field.paddy ? 1 : 0) : (field.paddy ? 0.85 : 1);
  var reasons = [];
  if (grade < 0.9) reasons.push('land grade ' + field.grade);
  if (off > 0) reasons.push('pH ' + ph + ' outside ' + lo + '–' + hi);
  if (water === 0) reasons.push('not a paddy field');
  else if (water < 1) reasons.push('paddy field: waterlogging risk for wheat');
  return { score: r2(grade * acidity * water), grade: grade, acidity: acidity, water: water, reasons: reasons };
}

// planned yield t/ha for a field and variety: variety potential reduced by the field's limitations
function targetYield(field, cultivar) {
  return r2(Number(cultivar.potential_yield) * suitability(field, cultivar).score);
}

// --------------------------------------------------------------------------------------------- data
async function load() {
  var fields = db.num(await db.query('SELECT f.*, d.name AS department_name FROM fields f LEFT JOIN departments d ON d.id = f.department_id ORDER BY f.id'),
    ['area_ha', 'ph', 'organic_matter']);
  var cultivars = db.num(await db.query('SELECT * FROM cultivars ORDER BY crop, id'), ['potential_yield', 'seed_price', 'ph_min', 'ph_max',
    'seed_rate_kg_ha', 'seed_recovery']);
  var norms = db.num(await db.query('SELECT * FROM process_norms ORDER BY crop, seq'), ['labor_manual', 'labor_mech', 'machine_h',
    'material_per_ha', 'material_price']);
  var prices = await priceList.need(priceList.PLAN_ITEMS); // labour, machine hour and seed prices from the prices table
  var water = db.num(await db.query('SELECT * FROM pl_water_norms'), ['irrigation_mm']);
  var hist = db.num(await db.query('SELECT field_id, cultivar_id, AVG(yield_t_ha) AS y, COUNT(*) AS n FROM yield_history GROUP BY field_id, cultivar_id'),
    ['y', 'n']);
  var seasons = await db.query('SELECT * FROM pl_crop_seasons');
  return { fields: fields, cultivars: cultivars, norms: norms, prices: prices, water: water, hist: hist, seasons: seasons,
    fieldById: index(fields), cultivarById: index(cultivars) };
}

function index(rows) { var m = {}; rows.forEach(function (r) { m[r.id] = r; }); return m; }

// seed sowing rate (kg/ha): the variety's own rate, else the crop's seed process norm ("Rice seed", "Wheat seed")
function seedRate(cultivar, ctx) {
  if (cultivar.seed_rate_kg_ha) return Number(cultivar.seed_rate_kg_ha);
  var n = ctx.norms.filter(function (x) { return x.crop === cultivar.crop && /seed$/i.test(x.material || '') && x.material_unit === 'kg'; })[0];
  return n ? n.material_per_ha : 0;
}

function histYield(fieldId, cultivarId, ctx) {
  var same = ctx.hist.filter(function (h) { return h.field_id === fieldId && h.cultivar_id === cultivarId; })[0];
  if (same) return r2(same.y);
  var all = ctx.hist.filter(function (h) { return h.field_id === fieldId; });
  if (!all.length) return null;
  var n = all.reduce(function (a, h) { return a + h.n; }, 0);
  return r2(all.reduce(function (a, h) { return a + h.y * h.n; }, 0) / n);
}

// Fills in the derived figures of a crop line (PL-007 .. PL-013).
function computeLine(l, ctx) {
  var f = ctx.fieldById[l.field_id] || {};
  var c = ctx.cultivarById[l.cultivar_id] || {};
  var area = Number(l.area_ha) || 0;
  var target = Number(l.target_yield_t_ha) || 0;
  var expected = area * target;
  var seedOut = expected * (Number(c.seed_recovery) || 0.85);
  var rate = seedRate(c, ctx);
  return Object.assign({}, l, {
    soil_no: f.soil_no, field_area_ha: f.area_ha, block_code: f.block_code, cultivar_name: c.name, cultivar_color: c.color,
    expected_t: r2(expected), seed_output_t: r2(seedOut), seed_rate_kg_ha: rate, seed_required_t: r2(area * rate / 1000),
    revenue: Math.round(seedOut * (Number(c.seed_price) || 0)),
    hist_yield_t_ha: l.hist_yield_t_ha !== undefined && l.hist_yield_t_ha !== null ? Number(l.hist_yield_t_ha) : histYield(l.field_id, l.cultivar_id, ctx),
    yield_vs_hist_pct: null
  });
}

function finishLine(l) {
  if (l.hist_yield_t_ha) l.yield_vs_hist_pct = r1(100 * (l.target_yield_t_ha - l.hist_yield_t_ha) / l.hist_yield_t_ha);
  return l;
}

// a default crop line for a field: its current variety, team and the planned yield for it
function defaultLine(field, cultivarId, ctx) {
  var c = ctx.cultivarById[cultivarId || field.cultivar_id];
  return finishLine(computeLine({ field_id: field.id, crop: c.crop, cultivar_id: c.id, department_id: field.department_id, area_ha: field.area_ha,
    target_yield_t_ha: targetYield(field, c), suitability: suitability(field, c).score }, ctx));
}

// PL-005: variety choice per field that maximises expected seed revenue. The crop of each field stays (it follows
// the field's water regime and the rotation); no variety may take more than `maxShare` of a crop's area, which keeps
// the seed programme diverse against weather and disease risk. Greedy: best gains first, within the shares.
function optimiseVarieties(lines, ctx, maxShare) {
  maxShare = maxShare || 0.5;
  var byCrop = {};
  lines.forEach(function (l) { byCrop[l.crop] = (byCrop[l.crop] || 0) + Number(l.area_ha); });
  var options = [];
  lines.forEach(function (l, i) {
    var f = ctx.fieldById[l.field_id];
    ctx.cultivars.filter(function (c) { return c.crop === l.crop && c.status === 'active'; }).forEach(function (c) {
      var s = suitability(f, c);
      if (s.score <= 0) return;
      var y = Number(c.potential_yield) * s.score;
      options.push({ i: i, c: c, s: s.score, y: r2(y), value: Number(l.area_ha) * y * (Number(c.seed_recovery) || 0.85) * Number(c.seed_price) });
    });
  });
  options.sort(function (a, b) { return b.value - a.value; });
  var used = {};
  var chosen = {};
  options.forEach(function (o) {
    if (chosen[o.i]) return;
    var l = lines[o.i];
    var cap = byCrop[l.crop] * maxShare;
    if ((used[o.c.id] || 0) + Number(l.area_ha) > cap + 1e-6) return;
    used[o.c.id] = (used[o.c.id] || 0) + Number(l.area_ha);
    chosen[o.i] = o;
  });
  return lines.map(function (l, i) {
    var o = chosen[i];
    if (!o) return l; // no variety fits within the shares: keep the current one
    return finishLine(computeLine(Object.assign({}, l, { cultivar_id: o.c.id, target_yield_t_ha: o.y, suitability: o.s, hist_yield_t_ha: null }), ctx));
  });
}

// --------------------------------------------------------------------------------------------- summaries
function summary(lines, targets) {
  var crops = {};
  lines.forEach(function (l) {
    var c = crops[l.crop] = crops[l.crop] || { crop: l.crop, area_ha: 0, expected_t: 0, seed_output_t: 0, seed_required_t: 0, revenue: 0, hist_t: 0, hist_area: 0, fields: 0 };
    c.fields++;
    c.area_ha += Number(l.area_ha);
    c.expected_t += l.expected_t;
    c.seed_output_t += l.seed_output_t;
    c.seed_required_t += l.seed_required_t;
    c.revenue += l.revenue;
    if (l.hist_yield_t_ha) { c.hist_t += l.hist_yield_t_ha * l.area_ha; c.hist_area += Number(l.area_ha); }
  });
  var cropRows = Object.keys(crops).map(function (k) {
    var c = crops[k];
    return { crop: c.crop, fields: c.fields, area_ha: r2(c.area_ha), target_yield_t_ha: c.area_ha ? r2(c.expected_t / c.area_ha) : 0,
      expected_t: r2(c.expected_t), seed_output_t: r2(c.seed_output_t), seed_required_t: r2(c.seed_required_t), revenue: Math.round(c.revenue),
      hist_yield_t_ha: c.hist_area ? r2(c.hist_t / c.hist_area) : null };
  });
  var varieties = {};
  lines.forEach(function (l) {
    var v = varieties[l.cultivar_id] = varieties[l.cultivar_id] || { cultivar_id: l.cultivar_id, cultivar_name: l.cultivar_name, crop: l.crop,
      color: l.cultivar_color, area_ha: 0, expected_t: 0, seed_output_t: 0, seed_required_t: 0, fields: 0 };
    v.fields++;
    v.area_ha = r2(v.area_ha + Number(l.area_ha));
    v.expected_t = r2(v.expected_t + l.expected_t);
    v.seed_output_t = r2(v.seed_output_t + l.seed_output_t);
    v.seed_required_t = r2(v.seed_required_t + l.seed_required_t);
  });
  var units = {};
  lines.forEach(function (l) {
    var u = units[l.department_id || 0] = units[l.department_id || 0] || { department_id: l.department_id, department_name: l.department_name, area_ha: 0, expected_t: 0, fields: 0 };
    u.fields++;
    u.area_ha = r2(u.area_ha + Number(l.area_ha));
    u.expected_t = r2(u.expected_t + l.expected_t);
  });
  var otherArea = (targets || []).reduce(function (a, t) { return a + (Number(t.area_ha) || 0); }, 0);
  return { crops: cropRows, varieties: Object.keys(varieties).map(function (k) { return varieties[k]; }),
    units: Object.keys(units).map(function (k) { return units[k]; }),
    totals: { area_ha: r2(cropRows.reduce(function (a, c) { return a + c.area_ha; }, 0) + otherArea), seed_area_ha: r2(cropRows.reduce(function (a, c) { return a + c.area_ha; }, 0)),
      other_area_ha: r2(otherArea), expected_t: r2(cropRows.reduce(function (a, c) { return a + c.expected_t; }, 0)),
      seed_output_t: r2(cropRows.reduce(function (a, c) { return a + c.seed_output_t; }, 0)),
      revenue: cropRows.reduce(function (a, c) { return a + c.revenue; }, 0) } };
}

// share of a day-of-year window that falls in each month (1..12)
function monthShares(startDoy, endDoy) {
  var out = {};
  var days = Math.max(1, endDoy - startDoy + 1);
  var acc = 0;
  for (var m = 0; m < 12; m++) {
    var s = acc + 1;
    var e = acc + MONTH_DAYS[m];
    acc = e;
    var overlap = Math.min(e, endDoy) - Math.max(s, startDoy) + 1;
    if (overlap > 0) out[m + 1] = overlap / days;
  }
  return out;
}

// PL-033 .. PL-040: resource requirements of the crop lines by month. Area-based process norms give labour,
// machine hours and materials; water norms give irrigation water; funding is the sum of the costs.
function resources(lines, ctx, mechRatio) {
  var m = mechRatio === undefined || mechRatio === null ? 0.5 : Number(mechRatio);
  var area = {};
  lines.forEach(function (l) { area[l.crop] = (area[l.crop] || 0) + Number(l.area_ha); });
  var acc = {};
  function add(type, item, month, qty, unit, cost) {
    if (!(qty > 0)) return;
    var k = type + '|' + item + '|' + month;
    var r = acc[k] = acc[k] || { resource_type: type, item: item, month: month, quantity: 0, unit: unit, cost: 0 };
    r.quantity += qty;
    r.cost += cost || 0;
  }
  var labourPrice = ctx.prices.labor_md;
  var machinePrice = ctx.prices.machine_h;
  ctx.norms.forEach(function (n) {
    var a = area[n.crop];
    if (!a) return;
    var shares = monthShares(n.start_doy, n.end_doy);
    Object.keys(shares).forEach(function (mo) {
      var sh = shares[mo] * a;
      var md = sh * (n.labor_manual * (1 - m) + n.labor_mech * m);
      add('labor', n.crop === 'rice' ? 'Rice production labour' : 'Wheat production labour', Number(mo), md, 'man-days', md * labourPrice);
      if (n.equipment_type && n.machine_h > 0) add('machinery', n.equipment_type, Number(mo), sh * n.machine_h * m, 'h', sh * n.machine_h * m * machinePrice);
      if (n.material && n.material_per_ha > 0) add('material', n.material, Number(mo), sh * n.material_per_ha, n.material_unit, sh * n.material_per_ha * n.material_price);
    });
  });
  ctx.water.forEach(function (w) {
    var a = area[w.crop];
    if (a) add('water', w.crop === 'rice' ? 'Irrigation water (rice)' : 'Irrigation water (wheat)', w.month, a * w.irrigation_mm * 10, 'm³', 0);
  });
  var rows = Object.keys(acc).map(function (k) { return acc[k]; });
  var funding = {};
  rows.forEach(function (r) { funding[r.month] = (funding[r.month] || 0) + r.cost; });
  Object.keys(funding).forEach(function (mo) { rows.push({ resource_type: 'funding', item: 'Production funding', month: Number(mo), quantity: funding[mo], unit: 'currency', cost: funding[mo] }); });
  return rows.map(function (r) { return Object.assign(r, { quantity: r2(r.quantity), cost: r2(r.cost) }); })
    .sort(function (a, b) { return a.resource_type.localeCompare(b.resource_type) || a.item.localeCompare(b.item) || a.month - b.month; });
}

// PL-034 / PL-035: water the pumping stations can deliver per month (pumps not in fault, configured daily hours)
async function waterSupply() {
  var hours = await settings.num('planning.pump_hours_per_day', 16);
  var r = await db.one("SELECT COALESCE(SUM(flow_m3h), 0) AS flow FROM irrigation_pumps WHERE status <> 'fault'");
  var flow = Number(r.flow);
  var out = [];
  for (var mo = 1; mo <= 12; mo++) out.push({ month: mo, available_m3: Math.round(flow * hours * MONTH_DAYS[mo - 1]) });
  return { pump_flow_m3h: flow, hours_per_day: hours, months: out };
}

function waterBalance(res, supply) {
  return supply.months.map(function (s) {
    var need = res.filter(function (r) { return r.resource_type === 'water' && r.month === s.month; }).reduce(function (a, r) { return a + r.quantity; }, 0);
    return { month: s.month, required_m3: Math.round(need), available_m3: s.available_m3, balance_m3: Math.round(s.available_m3 - need),
      utilisation_pct: s.available_m3 ? r1(100 * need / s.available_m3) : null };
  });
}

module.exports = { suitability: suitability, targetYield: targetYield, load: load, computeLine: computeLine, finishLine: finishLine,
  defaultLine: defaultLine, optimiseVarieties: optimiseVarieties, summary: summary, resources: resources, monthShares: monthShares,
  waterSupply: waterSupply, waterBalance: waterBalance, seedRate: seedRate };
