// CPS agricultural intelligence engine on the measured farm data (engine reference, Smart_Farm_Agricultural_Intelligence_
// Engine.pdf). Every result carries its status after the reference's error taxonomy: OK (validated inputs), ESTIMATED
// (a documented substitution), STALE, NOT_APPLICABLE (unsupported crop or system). Nothing here operates equipment.
//   GET /water-balance       F01 Penman-Monteith ET0 from the weather station, F02 Kc by growth stage, F03-F05 root-zone
//                            water balance with stress, A01 Kalman fusion with the soil probes, A02 irrigation proposal
//                            and F06 dose (gross depth, volume, pump run time). Flooded paddies: ETc + percolation against
//                            the measured ponded water (the depletion model does not apply to standing water).
//   GET /greenhouse-climate  F20 air VPD and dew point, F21 daily light integral, against the greenhouse limits
//   GET /sensor-health       §1 data quality: flat-line (stuck) sensors, robust z-score against the sensor's own week,
//                            disagreement with redundant sensors of the same kind (F37), Kalman-smoothed value (A01)
var router = require('express').Router();
var db = require('../../core/db');
var h = require('../../core/http');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var fx = require('../../core/formulas');
var agro = fx.agro, st = fx.stats;
var et0 = require('../lib/et0');
var site = et0.site, weatherDays = et0.weatherDays, forecastDays = et0.forecastDays;

function r(v, n) { if (v === null || v === undefined || !isFinite(v)) return null; var f = Math.pow(10, n === undefined ? 2 : n); return Math.round(v * f) / f; }
// ------------------------------------------------------------------ GET /water-balance
router.get('/water-balance', h.wrap(async function (req, res) {
  var loc = await site();
  var fcPct = await settings.num('cps.field_capacity_pct', 34);
  var eta = await settings.num('cps.irrigation_efficiency', 0.7);
  var perc = await settings.num('cps.paddy_percolation_mm', 3);
  var fields = db.num(await db.query("SELECT f.id, f.soil_no, f.crop, f.paddy, f.area_ha, f.water_holding_capacity AS whc, DATE_FORMAT(f.sowing_date, '%Y-%m-%d') AS sowing_date, " +
    "c.maturity_days, c.name AS cultivar FROM fields f JOIN cultivars c ON c.id = f.cultivar_id WHERE f.status = 'active' AND f.sowing_date IS NOT NULL ORDER BY f.id"),
  ['area_ha', 'whc', 'maturity_days', 'paddy']);
  var first = fields.reduce(function (a, f) { return f.sowing_date < a ? f.sowing_date : a; }, dates.today());
  var days = await weatherDays(first, loc);
  var fc = await forecastDays(loc);
  // daily mean probe readings per field (volumetric soil moisture %, paddy water level cm)
  var probe = {};
  db.num(await db.query("SELECT s.field_id, DATE_FORMAT(r.measured_at, '%Y-%m-%d') AS d, r.metric, AVG(r.value) AS v FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id " +
    "WHERE s.kind = 'soil' AND r.quality = 'ok' AND r.metric IN ('soil_moisture', 'water_level') AND r.measured_at >= ? GROUP BY s.field_id, d, r.metric", [first]), ['v'])
    .forEach(function (x) { ((probe[x.field_id] = probe[x.field_id] || {})[x.d] = probe[x.field_id][x.d] || {})[x.metric] = x.v; });
  // recorded irrigation (schedules marked done): depth on the start day and every interval up to the end day
  var irr = {};
  (await db.query("SELECT field_id, DATE_FORMAT(start_date, '%Y-%m-%d') AS a, DATE_FORMAT(end_date, '%Y-%m-%d') AS b, depth_mm, interval_days FROM wm_schedules WHERE status = 'done'"))
    .forEach(function (s) {
      var step = Math.max(1, Number(s.interval_days) || 1000);
      for (var d = dates.parse(s.a); dates.ymd(d) <= s.b; d = dates.addDays(d, step)) { var m = irr[s.field_id] = irr[s.field_id] || {}; m[dates.ymd(d)] = (m[dates.ymd(d)] || 0) + Number(s.depth_mm); }
    });
  var pumps = await db.one("SELECT SUM(flow_m3h) AS q FROM irrigation_pumps WHERE status = 'running'");
  var flow = Number(pumps.q || 0);
  var out = fields.map(function (f) {
    var crop = agro.KC[f.crop] ? f.crop : null;
    var season = function (d) { return dates.daysBetween(f.sowing_date, d) / f.maturity_days; };
    var today = dates.today(), frac = season(today);
    var base = { id: f.id, soil_no: f.soil_no, crop: f.crop, cultivar: f.cultivar, area_ha: f.area_ha, season_pct: r(100 * Math.min(1, frac), 0),
      kc: crop ? r(agro.kcAt(f.crop, frac), 2) : null, root_m: crop ? r(agro.rootDepth(f.crop, frac), 2) : null };
    if (!crop) return Object.assign(base, { status: 'NOT_APPLICABLE', reason: 'no crop coefficients for ' + f.crop });
    var mine = days.filter(function (w) { return w.date >= f.sowing_date; });
    var est = mine.some(function (w) { return w.status !== 'OK'; });
    var etcSum = 0, rainSum = 0, irrSum = 0;
    mine.forEach(function (w) { etcSum += agro.kcAt(f.crop, season(w.date)) * w.et0; rainSum += Number(w.rain || 0); irrSum += (irr[f.id] || {})[w.date] || 0; });
    var etcToday = mine.length ? agro.kcAt(f.crop, frac) * mine[mine.length - 1].et0 : null;
    if (f.paddy) {
      // flooded paddy: the water need is ETc + percolation; the reserve is the measured ponded water
      var lastLevel = null, lastDay = null;
      Object.keys(probe[f.id] || {}).sort().forEach(function (d) { if (probe[f.id][d].water_level !== undefined) { lastLevel = probe[f.id][d].water_level; lastDay = d; } });
      var need = (etcToday || 0) + perc;
      var reserveDays = lastLevel !== null && need > 0 ? lastLevel * 10 / need : null;
      return Object.assign(base, { status: 'NOT_APPLICABLE', reason: 'flooded paddy: root-zone depletion (F03-F05) does not apply to standing water',
        etc_today_mm: r(etcToday), percolation_mm: perc, water_need_mm_day: r(need), ponded_mm: lastLevel === null ? null : r(lastLevel * 10, 0), measured_on: lastDay,
        reserve_days: r(reserveDays, 1), season_etc_mm: r(etcSum, 0), season_rain_mm: r(rainSum, 0), season_irrigation_mm: r(irrSum, 0),
        proposal: reserveDays !== null && reserveDays < 3 ? { action: 'Top up the paddy to 4 cm', net_mm: r(40 - lastLevel * 10 + need, 0) } : null });
    }
    // dryland root zone: FAO-56 balance from sowing, fused with the probe (scalar Kalman filter on the depletion)
    var dr = 0, P = 25, dp = 0, measured = 0, last = null, conflicts = 0, lastConflict = false;
    var thetaFc = fcPct / 100;
    mine.forEach(function (w) {
      var zr = agro.rootDepth(f.crop, season(w.date));
      var tawD = agro.taw(thetaFc, thetaFc - f.whc / 1000, zr), rawD = agro.raw(agro.KC[f.crop].p, tawD);
      var k = agro.ks(dr, tawD, rawD);
      var etcD = agro.etcAdjusted(k, agro.kcAt(f.crop, season(w.date)), 0, w.et0);
      var p = Number(w.rain || 0), step = agro.waterBalanceStep({ dr_prev: dr, p: p, ro: agro.runoffCN(p, 75), i: (irr[f.id] || {})[w.date] || 0, etc: etcD, taw: tawD });
      dr = step.dr; dp += step.dp;
      P += Math.pow(0.25 * etcD, 2) + 1; // model uncertainty grows by about a quarter of the day's ET, mm²
      var m = (probe[f.id] || {})[w.date];
      if (m && m.soil_moisture !== undefined) {
        var z = 1000 * (thetaFc - m.soil_moisture / 100) * zr, R = Math.pow(1000 * 0.03 * zr, 2); // probe ± 3 % vol
        // innovation test: a reading further than 3 sigma from the balance's prediction is a disagreement worth a look
        // (a faulty or badly placed probe, or a soil whose field capacity differs from the setting)
        lastConflict = Math.abs(z - dr) > 3 * Math.sqrt(P + R);
        if (lastConflict) conflicts++;
        var s = st.kalmanStep({ A: [[1]], Q: [[0]], C: [[1]], R: [[R]] }, [dr], [[P]], null, [z]);
        dr = Math.max(0, Math.min(tawD, s.x[0])); P = s.P[0][0]; measured++;
        last = { date: w.date, theta_pct: r(m.soil_moisture, 1), dr_measured: r(Math.max(0, z), 1) };
      }
    });
    var zrNow = agro.rootDepth(f.crop, frac), tawN = agro.taw(thetaFc, thetaFc - f.whc / 1000, zrNow), rawN = agro.raw(agro.KC[f.crop].p, tawN);
    // projection over the forecast (no rain assumed) until readily available water is used
    var drF = dr, reach = null;
    fc.forEach(function (w, i) {
      var k = agro.ks(drF, tawN, rawN);
      drF = agro.waterBalanceStep({ dr_prev: drF, p: 0, etc: agro.etcAdjusted(k, agro.kcAt(f.crop, season(w.date)), 0, w.et0), taw: tawN }).dr;
      if (reach === null && drF > rawN) reach = i + 1;
    });
    var proposal = null;
    if (dr > rawN || (reach !== null && reach <= 3)) {
      var dose = agro.irrigationDose(Math.max(dr, drF), eta, f.area_ha * 10000, flow > 0 ? flow * 1000 / 60 : 0);
      proposal = { action: 'Irrigate to field capacity', net_mm: r(Math.max(dr, drF), 0), gross_mm: r(dose.gross_mm, 0), volume_m3: r(dose.volume_m3, 0),
        pump_hours: dose.minutes === null ? null : r(dose.minutes / 60, 1), efficiency: eta, by: reach === null ? 'now' : 'within ' + reach + ' day(s)' };
    }
    return Object.assign(base, {
      status: est || !measured ? 'ESTIMATED' : 'OK',
      reason: !measured ? 'no probe reading: model only' : lastConflict ? 'the latest probe reading disagrees with the balance by more than 3 sigma' : est ? 'some days lack wind or radiation readings' : null,
      probe_conflicts: conflicts, probe_check: lastConflict && last ? { probe_mm: last.dr_measured, model_mm: r(dr, 1),
        hint: last.dr_measured > tawN ? 'the probe reads below the wilting point: check the probe, or the field capacity of this soil' : 'check the probe placement, or the field capacity of this soil' } : null,
      taw_mm: r(tawN, 0), raw_mm: r(rawN, 0), dr_mm: r(dr, 1), dr_sd_mm: r(Math.sqrt(P), 1), ks: r(agro.ks(dr, tawN, rawN), 2),
      etc_today_mm: r(etcToday), season_etc_mm: r(etcSum, 0), season_rain_mm: r(rainSum, 0), season_irrigation_mm: r(irrSum, 0), deep_percolation_mm: r(dp, 0),
      probe_days: measured, last_probe: last, days_to_stress: dr > rawN ? 0 : reach, proposal: proposal
    });
  });
  var recent = days.slice(-14);
  res.json({
    location: loc, settings: { field_capacity_pct: fcPct, irrigation_efficiency: eta, paddy_percolation_mm: perc, running_pump_flow_m3h: flow },
    et0: { days: recent, forecast: fc, mean_mm: r(st.mean(recent.map(function (d) { return d.et0; })), 2) },
    fields: out,
    method: 'FAO-56 Penman-Monteith ET0 (F01) x stage Kc (F02); root-zone balance with runoff (curve number 75) and deep percolation (F03-F04); ' +
      'stress Ks (F05); probe readings fused by a Kalman filter (A01), a reading more than 3 sigma from the prediction flagged for a check; forecast projection without rain (A02); dose by F06. Proposals need approval.'
  });
}));

// ------------------------------------------------------------------ GET /greenhouse-climate
router.get('/greenhouse-climate', h.wrap(async function (req, res) {
  var factor = await settings.num('cps.lux_to_ppfd', 0.0185);
  var houses = db.num(await db.query("SELECT id, code, name, area_m2, t_min, t_max, rh_min, rh_max, co2_max FROM cps_greenhouses WHERE status <> 'retired' ORDER BY id"),
    ['area_m2', 't_min', 't_max', 'rh_min', 'rh_max', 'co2_max']);
  var rows = db.num(await db.query("SELECT s.greenhouse_id, r.metric, r.value, r.measured_at FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id " +
    "WHERE s.kind = 'greenhouse' AND r.quality = 'ok' AND r.measured_at >= CURDATE() - INTERVAL 1 DAY ORDER BY r.measured_at"), ['value']);
  var by = {};
  rows.forEach(function (x) { ((by[x.greenhouse_id] = by[x.greenhouse_id] || {})[x.metric] = by[x.greenhouse_id][x.metric] || []).push(x); });
  var today = dates.today();
  function integrate(series, day) {
    var pts = series.filter(function (x) { return String(x.measured_at).slice(0, 10) === day; });
    var steps = [];
    for (var i = 1; i < pts.length; i++) {
      var dt = (new Date(pts[i].measured_at) - new Date(pts[i - 1].measured_at)) / 1000;
      if (dt > 0 && dt <= 7200) steps.push({ ppfd: (agro.luxToPpfd(pts[i].value, factor) + agro.luxToPpfd(pts[i - 1].value, factor)) / 2, dt_s: dt }); // gaps over 2 h are not bridged
    }
    return pts.length > 1 ? agro.dli(steps) : null; // E-F21 over trapezoid steps
  }
  res.json({ ppfd_factor: factor, houses: houses.map(function (g) {
    var m = by[g.id] || {};
    var last = function (k) { var a = m[k] || []; return a.length ? a[a.length - 1] : null; };
    var t = last('temperature'), rh = last('humidity'), co2 = last('co2'), lux = last('light');
    var vpd = t && rh ? agro.vpdAir(t.value, rh.value) : null, dew = t && rh ? agro.dewPoint(t.value, rh.value) : null;
    var at = t ? new Date(t.measured_at) : null;
    var stale = !at || Date.now() - at.getTime() > 3 * 3600000;
    var warnings = [];
    if (vpd !== null && vpd < 0.3) warnings.push('VPD ' + r(vpd) + ' kPa: condensation and disease risk, ventilate or heat');
    if (vpd !== null && vpd > 1.6) warnings.push('VPD ' + r(vpd) + ' kPa: high transpiration demand, check irrigation and shading');
    if (t && (t.value < g.t_min || t.value > g.t_max)) warnings.push('Temperature ' + r(t.value, 1) + ' °C outside ' + g.t_min + ' .. ' + g.t_max + ' °C');
    if (rh && (rh.value < g.rh_min || rh.value > g.rh_max)) warnings.push('Humidity ' + r(rh.value, 0) + ' % outside ' + g.rh_min + ' .. ' + g.rh_max + ' %');
    if (co2 && g.co2_max && co2.value > g.co2_max) warnings.push('CO₂ ' + r(co2.value, 0) + ' ppm above ' + g.co2_max);
    return { id: g.id, code: g.code, name: g.name, status: stale ? 'STALE' : 'ESTIMATED', measured_at: t ? t.measured_at : null,
      temperature: t ? r(t.value, 1) : null, humidity: rh ? r(rh.value, 0) : null, co2: co2 ? r(co2.value, 0) : null,
      vpd_kpa: r(vpd), dew_point: r(dew, 1), ppfd: lux ? r(agro.luxToPpfd(lux.value, factor), 0) : null,
      dli_today: r(integrate(m.light || [], today), 1), dli_yesterday: r(integrate(m.light || [], dates.ymd(dates.addDays(new Date(), -1))), 1),
      warnings: warnings, note: 'PPFD and DLI are estimated from illuminance (lux x ' + factor + '); a quantum sensor would make them measured.' };
  }) });
}));

// ------------------------------------------------------------------ GET /sensor-health
var SKIP_FLAT = { rainfall: 1, solar: 1, light: 1, wind_dir: 1, flow: 1 }; // long runs of the same value are normal (no rain, night, idle pump)
router.get('/sensor-health', h.wrap(async function (req, res) {
  var hours = Math.max(6, Math.min(168, Number(req.query.hours) || 48));
  var rows = db.num(await db.query("SELECT r.sensor_id, s.sensor_no, s.kind, s.field_id, s.greenhouse_id, r.metric, r.value, r.measured_at FROM cps_readings r " +
    "JOIN cps_sensors s ON s.id = r.sensor_id WHERE r.quality = 'ok' AND s.status = 'active' AND r.measured_at >= NOW() - INTERVAL 7 DAY ORDER BY r.measured_at"), ['value']);
  var limits = {};
  db.num(await db.query('SELECT sensor_id, metric, valid_min, valid_max FROM cps_sensor_metrics'), ['valid_min', 'valid_max'])
    .forEach(function (l) { limits[l.sensor_id + '|' + l.metric] = l; });
  var series = {};
  rows.forEach(function (x) { var k = x.sensor_id + '|' + x.metric; (series[k] = series[k] || { sensor_id: x.sensor_id, sensor_no: x.sensor_no, kind: x.kind, metric: x.metric, pts: [] }).pts.push(x); });
  var since = Date.now() - hours * 3600000;
  var latestByKind = {};
  Object.keys(series).forEach(function (k) { var s = series[k], l = s.pts[s.pts.length - 1]; (latestByKind[s.kind + '|' + s.metric] = latestByKind[s.kind + '|' + s.metric] || []).push(l.value); });
  var findings = [], checked = 0;
  Object.keys(series).forEach(function (k) {
    var s = series[k], recent = s.pts.filter(function (p) { return new Date(p.measured_at).getTime() >= since; });
    if (!recent.length) return;
    checked++;
    var vals = recent.map(function (p) { return p.value; }), lim = limits[k];
    var span = lim ? lim.valid_max - lim.valid_min : 100;
    var latest = recent[recent.length - 1].value;
    var flat = SKIP_FLAT[s.metric] ? null : st.flatline(vals, Math.min(24, Math.max(8, Math.round(vals.length / 3))), Math.max(1e-6, span * 1e-4));
    var week = s.pts.filter(function (p) { return new Date(p.measured_at).getTime() < since; }).map(function (p) { return p.value; });
    var z = week.length >= 20 ? st.robustZ(latest, week) : null;
    var peers = latestByKind[s.kind + '|' + s.metric] || [];
    var zPeer = peers.length >= 4 ? st.robustZ(latest, peers) : null;
    var smooth = st.kalman1D(vals.slice(-48), Math.pow(span * 0.002, 2), Math.pow(span * 0.01, 2));
    var issues = [];
    if (flat && flat.flat) issues.push({ check: 'flat line', severity: 'warning', detail: 'the last ' + flat.run + ' readings are the same value (' + r(latest, 2) + '): the sensor may be stuck' });
    if (z !== null && Math.abs(z) > 6) issues.push({ check: 'own history', severity: 'info', detail: 'latest value is ' + r(z, 1) + ' robust SD from its own previous week' });
    if (zPeer !== null && Math.abs(zPeer) > 5) issues.push({ check: 'redundant sensors', severity: 'warning', detail: 'latest value differs by ' + r(zPeer, 1) + ' robust SD from the other ' + s.kind + ' sensors' });
    if (issues.length) findings.push({ sensor_id: s.sensor_id, sensor_no: s.sensor_no, kind: s.kind, metric: s.metric, latest: r(latest, 2),
      smoothed: r(smooth[smooth.length - 1].estimate, 2), readings: vals.length, issues: issues });
  });
  findings.sort(function (a, b) { return (b.issues.some(function (i) { return i.severity === 'warning'; }) ? 1 : 0) - (a.issues.some(function (i) { return i.severity === 'warning'; }) ? 1 : 0); });
  res.json({ hours: hours, series_checked: checked, findings: findings,
    method: 'flat line: the last readings within 0.01 % of the valid range; robust z (median / MAD) against the sensor\'s previous week and against the ' +
      'latest values of the other sensors of the same kind; Kalman-smoothed value for reference. Rain, light, solar, flow and wind direction are not ' +
      'tested for flat lines (long constant runs are normal).' });
}));

module.exports = router;
