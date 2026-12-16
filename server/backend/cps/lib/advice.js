// CPS decision support (SRS 5.7, CPS-035): recommendations derived from the measured state of the farm and the CPS
// predictions. Each recommendation names its evidence, whether that evidence is measured, predicted or both, and the
// method used (rule, pest risk model, linear programming for water allocation, CPS factor model). Recommendations
// never operate equipment: an accepted recommendation is forwarded to MES and done by people (SRS 5.7 safety).
// refresh() is idempotent: one live recommendation per fingerprint (category + subject); recommendations whose
// condition has gone are expired; dismissed ones are not raised again for three days.
var db = require('../../core/db');
var py = require('../../core/python');
var settings = require('../../core/settings');
var registers = require('../../core/registers');
var bus = require('../../core/events');
var est = require('./estimate');

var prices = require('../../core/prices');
var TARGET_MOISTURE = 28; // % volumetric, wheat root zone after irrigation
var ROOT_MM = 400; // root zone depth (mm)

function r(v, n) { var f = Math.pow(10, n === undefined ? 1 : n); return Math.round(v * f) / f; }
function fmtN(v) { return Math.round(v).toLocaleString('en-US'); }

async function irrigation(states, env, out) {
  var VALUE = await prices.seedValues(); // per tonne, by variety
  var needs = [];
  states.forEach(function (f) {
    if (!f.soil) return;
    if (f.crop === 'wheat' && f.soil.moisture !== null && f.soil.moisture < 20) {
      var mm = (TARGET_MOISTURE - f.soil.moisture) / 100 * ROOT_MM;
      needs.push({ f: f, mm: mm, m3: mm * 10 * f.area_ha, loss: 0.05,
        evidence: 'Measured: soil moisture ' + f.soil.moisture + ' % at probe ' + (f.probe ? f.probe.sensor_no : '') + ' (' + String(f.soil.at).slice(5, 16) +
          '), below the 20 % limit for wheat.' });
    } else if (f.crop === 'rice' && f.soil.water_level !== null && f.soil.water_level < 1 && f.progress_pct < 90) {
      var mm2 = (4 - f.soil.water_level) * 10 + 15;
      needs.push({ f: f, mm: mm2, m3: mm2 * 10 * f.area_ha, loss: 0.04,
        evidence: 'Measured: paddy water ' + f.soil.water_level + ' cm at probe ' + (f.probe ? f.probe.sensor_no : '') + ', below 1 cm during ' + (f.survey ? f.survey.stage : f.stage_expected) + '.' });
    }
  });
  if (!needs.length) return;
  var pumps = await db.query("SELECT SUM(flow_m3h) AS q, COUNT(*) AS n FROM irrigation_pumps WHERE status = 'running'");
  var hours = await settings.num('cps.irrigation_hours', 8);
  var cap = Number(pumps[0].q || 0) * hours * 0.5; // half of the running pump capacity is free for unplanned irrigation
  var lp = await py.run('irrigation_lp', { capacity_m3: cap, fields: needs.map(function (n) {
    return { id: n.f.id, need_m3: n.m3, benefit_per_m3: n.loss * n.f.yield.value * n.f.area_ha * VALUE[n.f.cultivar_id] / n.m3 };
  }) });
  var alloc = {};
  lp.allocation.forEach(function (a) { alloc[a.id] = a; });
  var rain = env.forecast.rain_days;
  needs.forEach(function (n) {
    var a = alloc[n.f.id] || { allocated_m3: 0, share: 0 };
    var full = a.share >= 0.99;
    var given = a.allocated_m3 === null || a.allocated_m3 === undefined ? n.m3 : Number(a.allocated_m3); // 0 m³ is an answer, not a gap
    out.push({ category: 'irrigation', fingerprint: 'irrigation:' + n.f.soil_no, field_id: n.f.id, priority: (n.f.soil.moisture !== null && n.f.soil.moisture < 18) || rain === 0 ? 'high' : 'medium',
      title: 'Irrigate ' + n.f.soil_no + ' · ' + Math.round(n.mm) + ' mm (' + fmtN(given) + ' m³)' + (full ? '' : given > 0 ? ' - partly, capacity shared' : ' - no free pumping capacity today'),
      rationale: n.evidence + ' Forecast: ' + rain + ' day(s) with rain in the next ' + env.forecast.days + ' days. Water allocated by linear programming over ' +
        needs.length + ' field(s) sharing ' + fmtN(cap) + ' m³ of free pumping capacity today (' + fmtN(a.allocated_m3) + ' of ' + fmtN(n.m3) + ' m³ needed).',
      basis: 'mixed', method: 'linear programming', action: 'Open the field inlet and apply ' + Math.round(n.mm) + ' mm; check the probe reading afterwards',
      quantity: r(given, 0), unit: 'm3', expected_gain: 'avoids about ' + Math.round(n.loss * 100) + ' % yield loss (' + r(n.loss * n.f.yield.production_t, 1) + ' t)', days: 2 });
  });
}

function nitrogen(states, out) {
  states.forEach(function (f) {
    var nu = f.nutrition;
    if (f.progress_pct > 75 || (nu.status !== 'deficient' && nu.status !== 'low SPAD')) return;
    var target = f.crop === 'rice' ? 40 : 42;
    var spad = nu.spad || target - 4;
    var nRate = Math.max(20, Math.min(60, Math.round((target - spad) * 5 / 5) * 5)); // 5 kg N per SPAD unit below target, in 5 kg steps
    var urea = nRate / 0.46 * f.area_ha;
    out.push({ category: 'fertilization', fingerprint: 'nitrogen:' + f.soil_no, field_id: f.id, priority: nu.status === 'deficient' ? 'high' : 'medium',
      title: 'Nitrogen top-dressing on ' + f.soil_no + ' · ' + nRate + ' kg N/ha',
      rationale: 'Measured: ' + (nu.status === 'deficient' ? 'nutrient diagnosis ' + nu.diag_date + ' reports N deficiency (N ' + nu.n_pct + ' %)' : 'SPAD ' + nu.spad + ' below 35') +
        (nu.spad_drop && nu.spad_drop > 0 ? ', SPAD down ' + nu.spad_drop + ' since the previous survey' : '') + '. Stage ' + (f.survey ? f.survey.stage : f.stage_expected) +
        ', ' + f.progress_pct + ' % of the season: still responsive to nitrogen.',
      basis: 'measured', method: 'rule (SPAD / N diagnosis)', action: 'Apply ' + fmtN(urea) + ' kg urea (46 % N) on ' + f.area_ha + ' ha',
      quantity: r(urea, 0), unit: 'kg', expected_gain: 'about +6 % yield (response model)', days: 7 });
  });
}

function pests(states, out) {
  states.forEach(function (f) {
    (f.risks || []).filter(function (x) { return x.level === 'high'; }).slice(0, 2).forEach(function (x) {
      var dose = x.dose_per_ha * f.area_ha;
      out.push({ category: 'pest_control', fingerprint: 'pest:' + f.soil_no + ':' + x.pest, field_id: f.id, priority: x.present ? 'high' : 'medium',
        title: (x.category === 'disease' ? 'Disease control' : 'Pest control') + ' on ' + f.soil_no + ' · ' + x.pest,
        rationale: (x.present ? 'Measured: ' + x.pest + ' recorded on this field (' + x.damaged_m2 + ' m² damaged). ' : '') +
          (x.neighbours.length ? 'Measured: present on neighbouring field(s) ' + x.neighbours.join(', ') + '. ' : '') +
          'Predicted: risk ' + x.risk_now + ' now and ' + x.risk_7d + ' in 7 days (pest risk model: temperature against the ' + x.optimum_temp + ' C optimum, humidity, spread).',
        basis: x.present || x.neighbours.length ? 'mixed' : 'predicted', method: 'pest risk model',
        action: x.control + ' - ' + x.pesticide + ' ' + r(dose, 2) + ' ' + x.dose_unit + ' (' + x.dose_per_ha + ' ' + x.dose_unit + '/ha)',
        quantity: r(dose, 2), unit: x.dose_unit, expected_gain: 'protects up to ' + (x.category === 'disease' ? 15 : 10) + ' % of the yield', days: 5 });
    });
  });
}

function weeds(states, out) {
  states.forEach(function (f) {
    if (!f.weeds || f.weeds.coverage_pct < 12 || f.progress_pct > 70) return;
    out.push({ category: 'weeding', fingerprint: 'weeding:' + f.soil_no, field_id: f.id, priority: f.weeds.coverage_pct >= 20 ? 'high' : 'medium',
      title: 'Weed control on ' + f.soil_no + ' · ' + f.weeds.species,
      rationale: 'Measured: weed survey ' + f.weeds.last + ' found ' + f.weeds.coverage_pct + ' % ground cover (' + f.weeds.species + '); the action threshold is 12 %.',
      basis: 'measured', method: 'rule (weed threshold)', action: f.crop === 'rice' ? 'Mechanical weeding between rows or a selective post-emergence herbicide' :
        'Selective herbicide against grass weeds before jointing', quantity: f.area_ha, unit: 'ha',
      expected_gain: 'avoids about ' + Math.round(Math.min(20, f.weeds.coverage_pct * 0.6)) + ' % yield loss', days: 10 });
  });
}

function harvest(states, env, out) {
  var rainSoon = env.forecast.daily.slice(0, 3).filter(function (d) { return d.conditions === 'rain'; }).length;
  states.forEach(function (f) {
    var m = f.mes_assessment;
    if (!m || m.readiness !== 'ready') return;
    out.push({ category: 'harvest', fingerprint: 'harvest:' + f.soil_no, field_id: f.id, priority: rainSoon || (m.lodging_pct || 0) > 10 ? 'high' : 'medium',
      title: 'Harvest ' + f.soil_no + ' now',
      rationale: 'Measured: maturity ' + m.maturity_pct + ' %, grain moisture ' + m.grain_moisture_pct + ' %, lodging ' + m.lodging_pct + ' % (MES harvest assessment). ' +
        'Forecast: ' + rainSoon + ' rainy day(s) in the next 3 days. Predicted yield ' + f.yield.value + ' t/ha (' + f.yield.production_t + ' t).',
      basis: 'mixed', method: 'rule (harvest window)', action: 'Schedule a combine and grain trucks for ' + f.area_ha + ' ha', quantity: f.yield.production_t, unit: 't',
      expected_gain: rainSoon ? 'avoids rain losses and drying costs' : 'keeps grain quality', days: 3 });
  });
}

function yieldGap(states, out) {
  states.forEach(function (f) {
    if (!f.plan || f.plan.vs_plan_pct === null || f.plan.vs_plan_pct > -12 || f.progress_pct < 30) return;
    var low = Object.keys(f.yield.factors).filter(function (k) { return k !== 'land_grade' && f.yield.factors[k] < 0.98; });
    out.push({ category: 'yield_gap', fingerprint: 'yieldgap:' + f.soil_no, field_id: f.id, priority: f.plan.vs_plan_pct < -20 ? 'high' : 'low',
      title: 'Yield on ' + f.soil_no + ' predicted ' + Math.abs(f.plan.vs_plan_pct) + ' % below plan',
      rationale: 'Predicted: ' + f.yield.value + ' t/ha against the planned ' + f.plan.target_yield_t_ha + ' t/ha (' + f.plan.plan_no + '). Limiting factors: ' +
        (low.length ? low.map(function (k) { return k.replace('_', ' ') + ' ' + f.yield.factors[k]; }).join(', ') : 'land grade and cultivar potential') + '.',
      basis: 'predicted', method: 'CPS factor model', action: 'Review the field with the team leader; correct the limiting factors or update the plan expectation',
      quantity: null, unit: null, expected_gain: null, days: 14 });
  });
}

function frost(states, env, out) {
  if (env.forecast.t_min === null || env.forecast.t_min > 2) return;
  ['rice', 'wheat'].forEach(function (crop) {
    var exposed = states.filter(function (f) {
      return f.crop === crop && (crop === 'rice' ? f.progress_pct > 40 && f.progress_pct < 95 : (f.survey && ['Emergence', 'Jointing', 'Heading'].indexOf(f.survey.stage) >= 0));
    });
    if (!exposed.length) return;
    out.push({ category: 'frost', fingerprint: 'frost:' + crop, field_id: null, priority: env.forecast.t_min < -2 ? 'high' : 'medium',
      title: 'Frost protection for ' + exposed.length + ' ' + crop + ' field(s)',
      rationale: 'Forecast: minimum ' + env.forecast.t_min + ' C in the next ' + env.forecast.days + ' days while ' + exposed.map(function (f) { return f.soil_no; }).join(', ') +
        ' are in a sensitive stage.', basis: 'predicted', method: 'rule (frost risk)',
      action: crop === 'rice' ? 'Deepen paddy water to 10-15 cm the evening before the frost night' : 'Irrigate the evening before and avoid nitrogen until it is over',
      quantity: exposed.reduce(function (a, f) { return a + f.area_ha; }, 0), unit: 'ha', expected_gain: 'avoids frost damage', days: 3 });
  });
}

async function greenhouses(out) {
  var rows = db.num(await db.query("SELECT g.id, g.code, g.name, g.t_min, g.t_max, g.rh_max, g.co2_max, r.metric, r.value, r.measured_at, s.sensor_no FROM cps_greenhouses g " +
    "JOIN cps_sensors s ON s.greenhouse_id = g.id JOIN (SELECT r2.sensor_id, r2.metric, MAX(r2.id) AS id FROM cps_readings r2 WHERE r2.quality = 'ok' " +
    'AND r2.measured_at > NOW() - INTERVAL 2 HOUR GROUP BY r2.sensor_id, r2.metric) m ON m.sensor_id = s.id JOIN cps_readings r ON r.id = m.id'),
  ['t_min', 't_max', 'rh_max', 'co2_max', 'value']);
  rows.forEach(function (x) {
    var rule = null;
    if (x.metric === 'temperature' && x.value > x.t_max) rule = ['Ventilate / shade ' + x.code, 'air temperature ' + r(x.value) + ' C above the ' + x.t_max + ' C target', 'Open the roof vents and draw the shade screen'];
    else if (x.metric === 'temperature' && x.value < x.t_min) rule = ['Heat ' + x.code, 'air temperature ' + r(x.value) + ' C below the ' + x.t_min + ' C target', 'Close the vents and start the heater'];
    else if (x.metric === 'humidity' && x.value > x.rh_max) rule = ['Reduce humidity in ' + x.code, 'humidity ' + r(x.value) + ' % above ' + x.rh_max + ' % (disease risk)', 'Ventilate for 30 min and stop misting'];
    else if (x.metric === 'co2' && x.value > x.co2_max) rule = ['Ventilate ' + x.code + ' (CO2)', 'CO2 ' + Math.round(x.value) + ' ppm above ' + x.co2_max + ' ppm', 'Open the vents for air exchange'];
    if (!rule) return;
    out.push({ category: 'greenhouse', fingerprint: 'greenhouse:' + x.code + ':' + x.metric, greenhouse_id: x.id, priority: x.metric === 'temperature' ? 'high' : 'medium',
      title: rule[0], rationale: 'Measured: ' + rule[1] + ' (' + x.sensor_no + ', ' + String(x.measured_at).slice(11, 16) + ').',
      basis: 'measured', method: 'rule (greenhouse targets)', action: rule[2] + ' - done by the greenhouse operator; CPS does not switch equipment',
      quantity: null, unit: null, expected_gain: 'keeps seedlings within target climate', days: 1 });
  });
}

async function sensors(out) {
  var rows = await db.query("SELECT id, sensor_no, name, comm_state, last_seen_at, calibration_due, calibration_due < CURDATE() AS overdue, field_id FROM cps_sensors " +
    "WHERE status = 'active' AND (comm_state = 'offline' OR calibration_due < CURDATE())");
  rows.forEach(function (s) {
    if (s.comm_state === 'offline') {
      out.push({ category: 'sensor', fingerprint: 'sensor:' + s.sensor_no + ':offline', sensor_id: s.id, field_id: s.field_id, priority: 'medium',
        title: 'Inspect sensor ' + s.sensor_no + ' (no data)', rationale: 'Measured: no reading since ' + (s.last_seen_at || 'installation') + '. Field decisions that rely on this probe use older data.',
        basis: 'measured', method: 'rule (device watchdog)', action: 'Check power, antenna and gateway channel; replace the probe if needed', quantity: null, unit: null, expected_gain: null, days: 3 });
    }
    if (Number(s.overdue)) {
      out.push({ category: 'sensor', fingerprint: 'sensor:' + s.sensor_no + ':calibration', sensor_id: s.id, field_id: s.field_id, priority: 'low',
        title: 'Calibrate sensor ' + s.sensor_no, rationale: 'Calibration was due on ' + s.calibration_due + '; readings may drift.',
        basis: 'measured', method: 'rule (calibration plan)', action: 'Calibrate against the reference instrument and record the date in the sensor register',
        quantity: null, unit: null, expected_gain: null, days: 14 });
    }
  });
}

async function candidates() {
  var ctx = await est.context();
  var states = est.fieldStates(ctx);
  var out = [];
  await irrigation(states, ctx.env, out);
  nitrogen(states, out);
  pests(states, out);
  weeds(states, out);
  harvest(states, ctx.env, out);
  frost(states, ctx.env, out);
  yieldGap(states, out);
  await greenhouses(out);
  await sensors(out);
  return out;
}

var refreshing = null;
async function refresh() {
  if (refreshing) return refreshing; // one refresh at a time; concurrent callers share it
  refreshing = (async function () {
    var list = await candidates();
    var live = await db.query("SELECT * FROM cps_recommendations WHERE status IN ('open', 'accepted') OR (status = 'dismissed' AND decided_at > NOW() - INTERVAL 3 DAY)");
    var byFp = {};
    live.forEach(function (x) { (byFp[x.fingerprint] = byFp[x.fingerprint] || []).push(x); });
    var res = { created: 0, updated: 0, expired: 0 };
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      seen[c.fingerprint] = true;
      var ex = byFp[c.fingerprint] || [];
      var open = ex.filter(function (x) { return x.status === 'open'; })[0];
      var until = c.days ? 'CURDATE() + INTERVAL ' + Number(c.days) + ' DAY' : 'NULL';
      if (open) {
        await db.query('UPDATE cps_recommendations SET priority = ?, title = ?, rationale = ?, basis = ?, method = ?, action = ?, quantity = ?, unit = ?, expected_gain = ?, ' +
          'refreshed_at = NOW(), valid_until = ' + until + " WHERE id = ? AND status = 'open'", [c.priority, c.title, c.rationale, c.basis, c.method, c.action, c.quantity, c.unit, c.expected_gain, open.id]);
        res.updated++;
      } else if (!ex.length) {
        await db.transaction(async function (q) {
          var no = await registers.nextNo(q, 'cps_recommendations', 'rec_no', 'REC', null);
          await q('INSERT INTO cps_recommendations (rec_no, category, fingerprint, field_id, greenhouse_id, sensor_id, priority, title, rationale, basis, method, action, quantity, unit, ' +
            'expected_gain, status, created_at, refreshed_at, valid_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, \'open\', NOW(), NOW(), ' + until + ')',
          [no, c.category, c.fingerprint, c.field_id || null, c.greenhouse_id || null, c.sensor_id || null, c.priority, c.title, c.rationale, c.basis, c.method, c.action,
            c.quantity === undefined ? null : c.quantity, c.unit || null, c.expected_gain || null]);
        });
        res.created++;
      }
    }
    // the condition is gone: open recommendations expire; accepted ones stay until MES reports them done
    var stale = live.filter(function (x) { return x.status === 'open' && !seen[x.fingerprint]; });
    if (stale.length) {
      // only those still open: one accepted (or dismissed) meanwhile keeps its decision
      var exp = await db.query("UPDATE cps_recommendations SET status = 'expired', decision_note = 'Condition no longer present', decided_at = NOW() WHERE id IN (?) AND status = 'open'",
        [stale.map(function (x) { return x.id; })]);
      res.expired = exp.affectedRows;
    }
    // one announcement per refresh that changed something (each insert and the expiry above are already committed)
    if (res.created || res.expired) await bus.emit(db.query, 'cps.recommendations.refreshed', res);
    return res;
  })();
  try { return await refreshing; } finally { refreshing = null; }
}

module.exports = { refresh: refresh, candidates: candidates };
