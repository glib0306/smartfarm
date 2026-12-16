// CPS sensor reading intake (SRS 5.2, CPS-004 .. CPS-010): every reading is validated, time stamped twice (device time
// and server time), stored with its quality (ok / suspect / rejected, never silently dropped), checked against the
// sensor's alarm limits, and mirrored into the MES tables (micro_climate, soil_readings) that the growth, pest and
// response models read. Used by the device API (POST /api/cps/ingest), manual entry and the hardware simulator.
var db = require('../../core/db');
var h = require('../../core/http');
var realtime = require('../../realtime');

var FUTURE_MS = 5 * 60000;
var MAX_AGE_MS = 30 * 86400000;
var SPIKE_WINDOW_MS = 3 * 3600000;
var LABEL = { temperature: 'air temperature', humidity: 'humidity', rainfall: 'rainfall', wind_speed: 'wind speed', wind_dir: 'wind direction',
  solar: 'solar radiation', pressure: 'air pressure', soil_moisture: 'soil moisture', soil_temp: 'soil temperature', water_level: 'water level',
  water_temp: 'water temperature', flow: 'flow', co2: 'CO2', light: 'light' };

function pad(n) { return (n < 10 ? '0' : '') + n; }
function fmt(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
function parseTs(v) {
  if (v === undefined || v === null || v === '') return null;
  var d = typeof v === 'number' ? new Date(v) : new Date(String(v).trim().replace(' ', 'T'));
  return isNaN(d.getTime()) ? false : d;
}
function round(v, n) { var f = Math.pow(10, n === undefined ? 2 : n); return Math.round(v * f) / f; }

async function sensorByNo(no) {
  var s = await db.one('SELECT * FROM cps_sensors WHERE sensor_no = ?', [String(no || '')]);
  if (!s) throw h.fail(404, 'Unknown device identifier "' + no + '": register the sensor first');
  return s;
}

async function limitsOf(sensorId) {
  var m = {};
  db.num(await db.query('SELECT * FROM cps_sensor_metrics WHERE sensor_id = ?', [sensorId]), ['valid_min', 'valid_max', 'max_step', 'alarm_low', 'alarm_high'])
    .forEach(function (r) { m[r.metric] = r; });
  return m;
}

// ------------------------------------------------------------------ alarms
async function openAlarm(where, params) {
  return db.one("SELECT * FROM cps_alarms WHERE status IN ('open', 'acknowledged') AND " + where + ' ORDER BY id DESC LIMIT 1', params);
}

async function raise(a) {
  var nowS = fmt(new Date());
  var cur = await openAlarm('category = ? AND sensor_id <=> ? AND metric <=> ? AND greenhouse_id <=> ?',
    [a.category, a.sensor_id || null, a.metric || null, a.greenhouse_id || null]);
  if (cur) {
    // a condition that persists (watchdog, calibration) refreshes the alarm without counting a new occurrence
    await db.query('UPDATE cps_alarms SET last_at = ?, occurrences = occurrences + ?, value = ?, message = ? WHERE id = ?',
      [nowS, a.persisting ? 0 : 1, a.value === undefined ? cur.value : a.value, a.message, cur.id]);
    return { id: cur.id, isNew: false };
  }
  var r = await db.query('INSERT INTO cps_alarms (category, sensor_id, field_id, greenhouse_id, metric, severity, message, value, limit_value, raised_at, last_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [a.category, a.sensor_id || null, a.field_id || null, a.greenhouse_id || null, a.metric || null,
    a.severity || 'warning', a.message, a.value === undefined ? null : a.value, a.limit_value === undefined ? null : a.limit_value, nowS, nowS]);
  realtime.publish('cps.events', 'alarm', { id: r.insertId, category: a.category, severity: a.severity || 'warning', message: a.message, text: a.message });
  realtime.publish('system.alerts', 'cps-alarm', { level: a.severity === 'warning' ? 'warning' : 'error', text: a.message });
  return { id: r.insertId, isNew: true };
}

async function clear(where, params, note) {
  var rows = await db.query("SELECT id, message FROM cps_alarms WHERE status IN ('open', 'acknowledged') AND " + where, params);
  if (!rows.length) return 0;
  await db.query("UPDATE cps_alarms SET status = 'cleared', cleared_at = NOW(), note = COALESCE(note, ?) WHERE id IN (?)",
    [note || 'Cleared automatically: value back within limits', rows.map(function (r) { return r.id; })]);
  realtime.publish('cps.events', 'alarm-cleared', { ids: rows.map(function (r) { return r.id; }),
    text: 'Cleared: ' + rows[0].message + (rows.length > 1 ? ' (and ' + (rows.length - 1) + ' more)' : '') });
  return rows.length;
}

async function checkLimits(s, lim, value) {
  var breach = null;
  if (lim.alarm_low !== null && value < lim.alarm_low) breach = { dir: 'below', limit: lim.alarm_low };
  else if (lim.alarm_high !== null && value > lim.alarm_high) breach = { dir: 'above', limit: lim.alarm_high };
  var where = "category = 'threshold' AND sensor_id = ? AND metric = ?";
  if (!breach) return clear(where, [s.id, lim.metric]);
  var text = s.sensor_no + ' · ' + s.name + ': ' + (LABEL[lim.metric] || lim.metric) + ' ' + round(value, 2) + ' ' + lim.unit + ' ' + breach.dir + ' the limit ' +
    breach.limit + ' ' + lim.unit;
  return raise({ category: 'threshold', sensor_id: s.id, field_id: s.field_id, greenhouse_id: s.greenhouse_id, metric: lim.metric,
    severity: lim.severity, message: text, value: value, limit_value: breach.limit });
}

// ------------------------------------------------------------------ mirror into the MES measurement tables
async function mirror(s, okRows) {
  var byTime = {};
  okRows.forEach(function (r) { (byTime[r.at] = byTime[r.at] || {})[r.metric] = r.value; });
  var times = Object.keys(byTime);
  var micro = [];
  var soil = [];
  times.forEach(function (t) {
    var v = byTime[t];
    if (s.kind === 'micro_climate' && s.legacy_id && v.temperature !== undefined && v.humidity !== undefined) {
      micro.push([s.legacy_id, t, v.temperature, v.humidity, v.wind_speed || 0, v.rainfall || 0, v.solar || 0]);
    }
    if (s.kind === 'soil' && s.field_id && v.soil_moisture !== undefined) {
      soil.push([s.field_id, t, v.water_level || 0, v.soil_moisture, v.soil_temp || 0, v.water_temp || 0]);
    }
  });
  if (micro.length) await db.query('INSERT INTO micro_climate (sensor_id, measured_at, temperature, humidity, wind_speed, rainfall, solar_radiation) VALUES ?', [micro]);
  if (soil.length) await db.query('INSERT INTO soil_readings (field_id, measured_at, water_level_cm, moisture_pct, soil_temp, water_temp) VALUES ?', [soil]);
}

// ------------------------------------------------------------------ intake
// list: [{ metric, value, measured_at }]; opts.source: device / simulator / manual
async function ingest(sensorNo, list, opts) {
  opts = opts || {};
  var s = typeof sensorNo === 'object' ? sensorNo : await sensorByNo(sensorNo);
  if (s.status === 'retired') throw h.fail(409, 'Sensor ' + s.sensor_no + ' is retired and no longer accepts readings');
  if (!Array.isArray(list) || !list.length) throw h.fail(400, 'No readings in the message');
  if (list.length > 5000) throw h.fail(413, 'At most 5000 readings per message');
  var lim = opts.limits || await limitsOf(s.id);
  var now = new Date();
  var nowS = fmt(now);
  var source = opts.source || 'device';

  // latest accepted value per metric (spike check) and time stamps already stored (duplicates), one query each.
  // "Latest" is by measurement time, not by arrival: readings a gateway sends late must not replace the reference.
  var last = {};
  if (!opts.bulk) {
    (await db.query('SELECT r.metric, r.value, r.measured_at FROM cps_readings r JOIN (SELECT metric, MAX(measured_at) AS at FROM cps_readings ' +
      "WHERE sensor_id = ? AND quality = 'ok' GROUP BY metric) m ON r.sensor_id = ? AND r.metric = m.metric AND r.measured_at = m.at AND r.quality = 'ok'",
    [s.id, s.id])).forEach(function (r) {
      last[r.metric] = { value: Number(r.value), at: parseTs(r.measured_at) };
    });
  }
  var parsed = list.map(function (r, i) {
    var raw = r && r.value !== undefined && r.value !== null ? String(r.value).slice(0, 40) : '';
    var v = r && typeof r.value === 'number' ? r.value : (raw.trim() !== '' && !isNaN(Number(raw)) ? Number(raw) : NaN);
    var at = parseTs(r && r.measured_at);
    return { i: i, metric: String((r && r.metric) || '').slice(0, 20), value: v, raw: raw, at: at === null ? now : at, badTime: at === false };
  });
  var seen = {};
  if (!opts.bulk) {
    var stamps = parsed.filter(function (p) { return !p.badTime; }).map(function (p) { return fmt(p.at); });
    if (stamps.length) {
      (await db.query('SELECT metric, measured_at FROM cps_readings WHERE sensor_id = ? AND measured_at IN (?)', [s.id, stamps])).forEach(function (r) {
        seen[r.metric + '|' + r.measured_at] = true;
      });
    }
  }
  parsed.sort(function (a, b) { return (a.badTime ? 0 : a.at.getTime()) - (b.badTime ? 0 : b.at.getTime()); });

  var out = { sensor_no: s.sensor_no, accepted: 0, suspect: 0, rejected: 0, duplicates: 0, results: [] };
  var rows = [];
  var okRows = [];
  var latestOk = {};
  parsed.forEach(function (p) {
    var l = lim[p.metric];
    var quality = 'ok';
    var reason = null;
    if (!l) { quality = 'rejected'; reason = 'metric "' + p.metric + '" is not configured for this sensor'; }
    else if (p.badTime) { quality = 'rejected'; reason = 'invalid time stamp'; p.at = now; }
    else if (!isFinite(p.value)) { quality = 'rejected'; reason = 'not a number'; }
    else if (p.at.getTime() - now.getTime() > FUTURE_MS) { quality = 'rejected'; reason = 'time stamp in the future'; }
    else if (now.getTime() - p.at.getTime() > MAX_AGE_MS) { quality = 'rejected'; reason = 'time stamp older than 30 days'; }
    else if (p.value < l.valid_min || p.value > l.valid_max) {
      quality = 'rejected'; reason = 'outside the physical range ' + l.valid_min + ' .. ' + l.valid_max + ' ' + l.unit;
    } else if (s.status === 'maintenance') { quality = 'suspect'; reason = 'sensor is in maintenance'; }
    else if (l.max_step !== null && last[p.metric] && Math.abs(p.at - last[p.metric].at) <= SPIKE_WINDOW_MS &&
      Math.abs(p.value - last[p.metric].value) > l.max_step) {
      quality = 'suspect'; reason = 'jump of ' + round(p.value - last[p.metric].value, 2) + ' ' + l.unit + ' since the previous reading';
    }
    var at = fmt(p.at);
    if (seen[p.metric + '|' + at]) { out.duplicates++; out.results[p.i] = { metric: p.metric, measured_at: at, quality: 'duplicate' }; return; }
    seen[p.metric + '|' + at] = true;
    out[quality === 'ok' ? 'accepted' : quality]++;
    out.results[p.i] = { metric: p.metric, measured_at: at, quality: quality, reason: reason }; // in the order of the message
    rows.push([s.id, p.metric, isFinite(p.value) && Math.abs(p.value) < 1e9 ? p.value : null, p.raw || null, at, nowS, quality, reason, source]);
    if (quality === 'ok') {
      okRows.push({ metric: p.metric, value: p.value, at: at });
      // a late (backfilled) reading is stored, but it neither becomes the reference nor raises or clears a limit alarm:
      // only a reading at least as new as the latest one stands for the current condition
      if (!last[p.metric] || p.at.getTime() >= last[p.metric].at.getTime()) {
        last[p.metric] = { value: p.value, at: p.at };
        latestOk[p.metric] = p.value;
      }
    }
  });
  for (var i = 0; i < rows.length; i += 800) {
    await db.query('INSERT INTO cps_readings (sensor_id, metric, value, raw_value, measured_at, received_at, quality, reason, source) VALUES ?', [rows.slice(i, i + 800)]);
  }

  // device status: the sensor has reported
  var wasState = s.comm_state;
  await db.query("UPDATE cps_sensors SET last_seen_at = ?, comm_state = 'online' WHERE id = ?", [nowS, s.id]);
  if (wasState !== 'online') {
    await clear("category = 'comm_failure' AND sensor_id = ?", [s.id], 'Cleared automatically: the sensor reports again');
    realtime.publish('acs.devices', 'sensor-state', { sensor_id: s.id, sensor_no: s.sensor_no, comm_state: 'online' });
  }
  var keys = Object.keys(latestOk);
  for (var k = 0; k < keys.length; k++) await checkLimits(s, lim[keys[k]], latestOk[keys[k]]);
  if (out.rejected) {
    var reasons = out.results.filter(function (r) { return r.quality === 'rejected'; }).map(function (r) { return r.metric + ': ' + r.reason; });
    await raise({ category: 'invalid_data', sensor_id: s.id, field_id: s.field_id, greenhouse_id: s.greenhouse_id, severity: 'warning',
      message: s.sensor_no + ' sent ' + out.rejected + ' invalid reading(s) - ' + reasons.slice(0, 2).join('; ') });
  }
  if (okRows.length) await mirror(s, okRows);
  realtime.publish('cps.events', 'readings', { sensor_id: s.id, sensor_no: s.sensor_no, accepted: out.accepted, suspect: out.suspect, rejected: out.rejected,
    latest: latestOk });
  if (!opts.verbose && out.results.length > 50) out.results = out.results.slice(-50);
  return out;
}

module.exports = { ingest: ingest, raise: raise, clear: clear, fmt: fmt, parseTs: parseTs, sensorByNo: sensorByNo, limitsOf: limitsOf, LABEL: LABEL };
