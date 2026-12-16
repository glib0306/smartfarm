// Hardware simulator and device watchdog (SRS 5.2, 6.5 "hardware simulators ... without claiming that simulated devices
// are physical equipment"). Only sensors registered with simulated = 1 are produced here; their readings go through the
// same intake as a real device (validation, alarms, mirroring) and carry source = 'simulator'.
//   simulator  every 30 s: each active simulated sensor whose reporting interval has passed sends one reading per metric.
//              Profiles: normal; noisy (about 1 in 25 readings is garbage, which the intake rejects); dropout (never reports,
//              so the watchdog raises a communication failure). When the server starts, the gap since the last stored
//              reading (at most 36 h) is back-filled so the history is continuous.
//   watchdog   every 60 s: online / late / offline from the last report and the reporting interval (CPS-008, CPS-009),
//              communication-failure alarms, overdue calibration alarms.
var db = require('../../core/db');
var settings = require('../../core/settings');
var realtime = require('../../realtime');
var intake = require('./ingest');
var maintenance = require('../../core/maintenance');

var TICK_MS = 30000;
var WATCH_MS = 60000;
var BACKFILL_MAX_H = 36;
var state = { running: false, ticks: 0, generated: 0, last_tick: null, started_at: null, backfilled: 0 };
var memory = {}; // sensor id -> metric -> last simulated value (random walks)
var dayCache = {};

function noise(a) { return (Math.random() * 2 - 1) * a; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function hourOf(d) { return d.getHours() + d.getMinutes() / 60; }
function diurnal(d) { return Math.sin((hourOf(d) - 9) / 24 * 2 * Math.PI); }
function daylight(d) { var hh = hourOf(d); return hh >= 6 && hh <= 19 ? Math.sin((hh - 6) / 13 * Math.PI) : 0; }
function ymd(d) { return intake.fmt(d).slice(0, 10); }

// the day's weather (observed, else forecast) shapes the simulated meteorology
async function dayWeather(d) {
  var key = ymd(d);
  if (dayCache[key]) return dayCache[key];
  var w = await db.one('SELECT t_max, t_min, humidity, rainfall FROM weather_daily WHERE obs_date = ?', [key]) ||
    await db.one('SELECT t_max, t_min, humidity, 0 AS rainfall FROM weather_forecast WHERE forecast_date = ?', [key]) ||
    await db.one('SELECT t_max, t_min, humidity, rainfall FROM weather_daily ORDER BY obs_date DESC LIMIT 1') || { t_max: 20, t_min: 10, humidity: 65, rainfall: 0 };
  var seed = Number(key.replace(/-/g, '')) % 97;
  dayCache[key] = { tmax: Number(w.t_max), tmin: Number(w.t_min), hum: Number(w.humidity), rain: Number(w.rainfall || 0),
    rainHours: [seed % 24, (seed * 7) % 24, (seed * 13) % 24, (seed * 19) % 24] };
  return dayCache[key];
}

function mem(s, metric, init) {
  var m = memory[s.id] = memory[s.id] || {};
  if (m[metric] === undefined) m[metric] = init;
  return m;
}

// one simulated value per metric of the sensor at time t (stepH: hours since the previous simulated reading)
// greenhouse outputs of the ACS (vents, heater, fans, misting, CO2, lamps) act on the simulated climate - only on
// current samples, never on the back-filled history
var acsLink = null;
function ghEffect(ghId, t) {
  if (Date.now() - t.getTime() > 300000) return null;
  try { acsLink = acsLink || require('../../hardware/client'); return acsLink.acs.greenhouseEffect(ghId); } catch (e) { return null; }
}

async function sample(s, metrics, t, stepH, pumps) {
  var w = await dayWeather(t);
  var sv = diurnal(t);
  var raining = w.rain > 0 && w.rainHours.indexOf(t.getHours()) >= 0;
  var rainNow = raining ? w.rain / 4 * Math.min(1, stepH) : 0;
  var off = ((s.id * 37) % 11 - 5) / 6; // station-to-station offset
  var out = {};
  var run = t.getHours() >= 6 && t.getHours() < 18;
  metrics.forEach(function (metric) {
    var v;
    if (s.kind === 'greenhouse') {
      var base = s.greenhouse_id === 1 ? 22 : 20;
      if (metric === 'temperature') v = base + 6.5 * sv + noise(0.6);
      else if (metric === 'humidity') v = clamp(76 - 12 * sv + noise(3), 40, 98);
      else if (metric === 'co2') v = 520 + (t.getHours() < 6 || t.getHours() > 20 ? 380 : 0) - 120 * Math.max(0, sv) + noise(30);
      else if (metric === 'light') v = 42000 * daylight(t) * (raining ? 0.4 : 1);
      var fx = ghEffect(s.greenhouse_id, t);
      if (fx && fx[metric]) { v += fx[metric]; if (metric === 'humidity') v = clamp(v, 30, 100); if (metric !== 'temperature') v = Math.max(0, v); }
    } else if (metric === 'temperature') v = (w.tmax + w.tmin) / 2 + (w.tmax - w.tmin) / 2 * sv + off + noise(0.4);
    else if (metric === 'humidity') v = clamp(w.hum - 15 * sv + (raining ? 15 : 0) + noise(3), 15, 100);
    else if (metric === 'rainfall') v = Math.round(rainNow * 10) / 10;
    else if (metric === 'wind_speed') v = Math.max(0, 2.2 + 1.6 * sv + noise(1.2));
    else if (metric === 'wind_dir') v = (200 + 40 * Math.sin(t.getTime() / 2.16e7) + noise(25) + 360) % 360;
    else if (metric === 'solar') v = 620 * daylight(t) * (raining ? 0.45 : 1);
    else if (metric === 'pressure') { var mp = mem(s, 'pressure', 1013); mp.pressure = clamp(mp.pressure + noise(0.4), 995, 1030); v = mp.pressure; }
    else if (metric === 'soil_moisture') {
      var ms = mem(s, metric, s._last.soil_moisture !== undefined ? s._last.soil_moisture : 35);
      var paddy = metrics.indexOf('water_level') >= 0;
      ms[metric] = paddy ? clamp(ms[metric] + noise(0.6) + (57 - ms[metric]) * 0.05, 45, 70)
        : clamp(ms[metric] - 0.05 * stepH + rainNow * 0.25 + noise(0.25), 8, 48); // 1 mm of rain on a 400 mm root zone = +0.25 %
      v = ms[metric];
    } else if (metric === 'water_level' && s.kind === 'soil') {
      var mw = mem(s, metric, s._last.water_level !== undefined ? s._last.water_level : 4);
      mw[metric] = mw[metric] - 0.04 * stepH + rainNow * 0.1 + noise(0.1);
      if (mw[metric] < 1.6) mw[metric] += 3; // the paddy is topped up by the irrigation schedule
      mw[metric] = clamp(mw[metric], 0, 12);
      v = mw[metric];
    } else if (metric === 'water_level' && s.feature_code === 'POND') {
      var mr = mem(s, metric, s._last.water_level !== undefined ? s._last.water_level : 4.2);
      mr[metric] = clamp(mr[metric] + (run ? -0.012 : 0.004) * stepH + rainNow * 0.002 + noise(0.003), 0.5, 7);
      v = mr[metric];
    } else if (metric === 'water_level') v = (run ? 0.82 : 0.55) + noise(0.04);
    else if (metric === 'soil_temp') v = 12 + 4 * sv + noise(0.8);
    else if (metric === 'water_temp') v = 14 + 4 * sv + noise(0.8);
    else if (metric === 'flow') {
      var p = pumps[s.pump_id];
      v = run && p && p.status === 'running' ? p.flow_m3h * (0.98 + noise(0.025)) : 0;
    } else v = 0;
    out[metric] = Math.round(v * 100) / 100;
  });
  return out;
}

async function simSensors() {
  var sensors = db.num(await db.query("SELECT s.*, (SELECT MAX(measured_at) FROM cps_readings r WHERE r.sensor_id = s.id AND r.source = 'simulator') AS last_at " +
    "FROM cps_sensors s WHERE s.simulated = 1 AND s.status = 'active' AND s.sim_profile <> 'dropout'"), ['poll_s']);
  var metricRows = await db.query('SELECT m.sensor_id, m.metric FROM cps_sensor_metrics m JOIN cps_sensors s ON s.id = m.sensor_id WHERE s.simulated = 1');
  var lastVals = await db.query("SELECT r.sensor_id, r.metric, r.value FROM cps_readings r JOIN (SELECT sensor_id, metric, MAX(id) AS id FROM cps_readings " +
    "WHERE quality = 'ok' AND metric IN ('soil_moisture', 'water_level') GROUP BY sensor_id, metric) m ON m.id = r.id");
  var byS = {};
  metricRows.forEach(function (r) { (byS[r.sensor_id] = byS[r.sensor_id] || []).push(r.metric); });
  var lv = {};
  lastVals.forEach(function (r) { (lv[r.sensor_id] = lv[r.sensor_id] || {})[r.metric] = Number(r.value); });
  sensors.forEach(function (s) { s.metrics = byS[s.id] || []; s._last = lv[s.id] || {}; });
  var pumps = {};
  db.num(await db.query('SELECT id, status, flow_m3h FROM irrigation_pumps'), ['flow_m3h']).forEach(function (p) { pumps[p.id] = p; });
  return { sensors: sensors, pumps: pumps };
}

function readingsFor(s, vals, t) {
  var at = intake.fmt(t);
  var list = Object.keys(vals).map(function (m) { return { metric: m, value: vals[m], measured_at: at }; });
  if (s.sim_profile === 'noisy' && list.length && Math.random() < 0.04) {
    var i = Math.floor(Math.random() * list.length);
    list[i].value = Math.random() < 0.5 ? 'ERR' : 999.9; // garbage from a failing probe: the intake rejects it
  }
  return list;
}

// fill the gap since the last simulated reading (server was stopped, or the database was imported this morning)
async function backfill() {
  var ctx = await simSensors();
  var now = new Date();
  var total = 0;
  for (var i = 0; i < ctx.sensors.length; i++) {
    var s = ctx.sensors[i];
    if (!s.metrics.length) continue;
    var step = Math.max(s.poll_s, 600) * 1000;
    var from = s.last_at ? intake.parseTs(s.last_at).getTime() : now.getTime() - 6 * 3600000;
    from = Math.max(from, now.getTime() - BACKFILL_MAX_H * 3600000);
    var list = [];
    for (var t = from + step; t <= now.getTime() - 1000; t += step) {
      var d = new Date(t);
      d.setSeconds(0, 0);
      var vals = await sample(s, s.metrics, d, step / 3600000, ctx.pumps);
      list = list.concat(readingsFor(s, vals, d));
    }
    if (!list.length) continue;
    var r = await intake.ingest(s, list, { source: 'simulator', bulk: true });
    total += r.accepted + r.suspect + r.rejected;
  }
  state.backfilled += total;
  return total;
}

async function tick() {
  if (state.busy || maintenance.on) return;
  state.busy = true;
  try {
    if ((await settings.get('cps.simulator', '1')) !== '1') return;
    var ctx = await simSensors();
    var now = new Date();
    for (var i = 0; i < ctx.sensors.length; i++) {
      var s = ctx.sensors[i];
      var last = s.last_at ? intake.parseTs(s.last_at).getTime() : 0;
      if (!s.metrics.length || now.getTime() - last < s.poll_s * 1000 - 1000) continue;
      var stepH = last ? Math.min(6, (now.getTime() - last) / 3600000) : s.poll_s / 3600;
      var vals = await sample(s, s.metrics, now, stepH, ctx.pumps);
      var r = await intake.ingest(s, readingsFor(s, vals, now), { source: 'simulator' });
      state.generated += r.accepted + r.suspect + r.rejected;
    }
    state.ticks++;
    state.last_tick = intake.fmt(now);
  } catch (e) {
    console.error('CPS simulator:', e.message);
  } finally {
    state.busy = false;
  }
}

// one reading now for one simulated sensor (the "poll" button of the sensor register)
async function pollOne(id) {
  var ctx = await simSensors();
  var s = ctx.sensors.filter(function (x) { return x.id === Number(id); })[0];
  if (!s) throw new Error('Not an active simulated sensor');
  var now = new Date();
  var last = s.last_at ? intake.parseTs(s.last_at).getTime() : 0;
  var vals = await sample(s, s.metrics, now, last ? Math.min(6, (now.getTime() - last) / 3600000) : s.poll_s / 3600, ctx.pumps);
  return intake.ingest(s, readingsFor(s, vals, now), { source: 'simulator' });
}

// ------------------------------------------------------------------ watchdog
async function watch() {
  if (maintenance.on) return;
  try {
    var factor = await settings.num('cps.offline_factor', 3);
    var rows = db.num(await db.query("SELECT id, sensor_no, name, field_id, greenhouse_id, poll_s, comm_state, last_seen_at, calibration_due, " +
      "TIMESTAMPDIFF(SECOND, last_seen_at, NOW()) AS age_s, calibration_due < CURDATE() AS cal_over FROM cps_sensors WHERE status = 'active'"), ['poll_s', 'age_s', 'cal_over']);
    for (var i = 0; i < rows.length; i++) {
      var s = rows[i];
      var st = s.last_seen_at === null ? 'unknown' : s.age_s > Math.max(600, factor * s.poll_s) ? 'offline' : s.age_s > 1.5 * s.poll_s + 60 ? 'late' : 'online';
      if (st !== s.comm_state) {
        await db.query('UPDATE cps_sensors SET comm_state = ? WHERE id = ?', [st, s.id]);
        realtime.publish('acs.devices', 'sensor-state', { sensor_id: s.id, sensor_no: s.sensor_no, comm_state: st });
      }
      if (st === 'offline' || st === 'unknown') {
        var mins = s.age_s === null ? null : Math.round(s.age_s / 60);
        await intake.raise({ category: 'comm_failure', sensor_id: s.id, field_id: s.field_id, greenhouse_id: s.greenhouse_id, severity: 'serious', persisting: true,
          message: s.sensor_no + ' · ' + s.name + ': no data ' + (mins === null ? 'received yet' : 'for ' + (mins >= 120 ? Math.round(mins / 60) + ' h' : mins + ' min')) +
            ' (expected every ' + Math.round(s.poll_s / 60) + ' min)' });
      }
      if (s.cal_over) {
        await intake.raise({ category: 'calibration', sensor_id: s.id, metric: null, severity: 'warning', persisting: true, message: s.sensor_no + ' calibration overdue since ' + s.calibration_due });
      } else {
        await intake.clear("category = 'calibration' AND sensor_id = ?", [s.id], 'Cleared: calibration recorded');
      }
    }
    // retired or maintenance sensors do not raise communication alarms
    await intake.clear("category = 'comm_failure' AND sensor_id IN (SELECT id FROM cps_sensors WHERE status <> 'active')", [], 'Cleared: sensor not in service');
  } catch (e) {
    console.error('CPS watchdog:', e.message);
  }
}

async function start(jobs) {
  if (state.running) return;
  state.running = true;
  state.started_at = intake.fmt(new Date());
  try {
    if ((await settings.get('cps.simulator', '1')) === '1') {
      var n = await backfill();
      if (n) console.log('CPS hardware simulator: back-filled ' + n + ' readings');
    }
  } catch (e) { console.error('CPS simulator back-fill:', e.message); }
  await watch();
  if (jobs) await jobs();
  state.timer = setInterval(tick, TICK_MS);
  state.watchTimer = setInterval(watch, WATCH_MS);
  setTimeout(tick, 2000);
}

module.exports = { start: start, tick: tick, watch: watch, backfill: backfill, pollOne: pollOne, state: state };
