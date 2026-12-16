// The daily weather record (weather_daily) from the weather station's own readings.
// weather_daily feeds the thermal time of the growth model, the yield and pest models, MES decision support and the weather
// pages. Until now nothing produced it after the database was imported, so the growth model's thermal time stopped at the import
// day. This job builds each recent day from the station's accepted readings (cps_readings, quality ok):
//   t_min / t_max / t_avg   lowest, highest and mean temperature
//   humidity                mean relative humidity
//   rainfall                the sum of the rainfall readings (each reading is the rain of its interval)
//   conditions              rain from 1 mm; otherwise sunny or cloudy by the day's mean daytime solar radiation (06-18 h)
//                           against the brightest day of the last 30 days at the station (sunny from 75 %)
// A day needs readings in at least MIN_HOURS different hours. Records that came from elsewhere (the import, an external feed;
// source other than 'CPS') are never overwritten; the job's own records (source 'CPS') are updated as the day goes on.
var db = require('../../core/db');

var MIN_HOURS = 6;
var RAIN_MM = 1;
var SUNNY_SHARE = 0.75;

function r(v, n) { var f = Math.pow(10, n === undefined ? 2 : n); return Math.round(Number(v) * f) / f; }

/** builds or updates the records of the last `days` days (today included); resolves to { written: [dates], skipped: [...] } */
async function update(days) {
  days = Math.max(1, Math.min(60, Number(days) || 3));
  var rows = db.num(await db.query("SELECT DATE_FORMAT(r.measured_at, '%Y-%m-%d') AS d, r.metric, MIN(r.value) AS mn, MAX(r.value) AS mx, " +
    'AVG(r.value) AS av, SUM(r.value) AS sm, COUNT(DISTINCT HOUR(r.measured_at)) AS hours, ' +
    'AVG(CASE WHEN HOUR(r.measured_at) >= 6 AND HOUR(r.measured_at) < 18 THEN r.value END) AS day_av ' +
    "FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id WHERE s.kind = 'weather_station' AND s.status <> 'retired' AND r.quality = 'ok' " +
    "AND r.metric IN ('temperature', 'humidity', 'rainfall', 'solar') AND r.measured_at >= CURDATE() - INTERVAL ? DAY AND r.measured_at < CURDATE() + INTERVAL 1 DAY " +
    'GROUP BY d, r.metric', [days - 1]), ['mn', 'mx', 'av', 'sm', 'hours', 'day_av']);
  // the brightest day of the last 30 days: the reference for sunny or cloudy
  var ref = await db.one("SELECT MAX(x.v) AS v FROM (SELECT DATE(r.measured_at) AS d, AVG(r.value) AS v FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id " +
    "WHERE s.kind = 'weather_station' AND r.metric = 'solar' AND r.quality = 'ok' AND HOUR(r.measured_at) >= 6 AND HOUR(r.measured_at) < 18 " +
    'AND r.measured_at >= CURDATE() - INTERVAL 30 DAY GROUP BY d) x');
  var solarRef = ref && ref.v !== null ? Number(ref.v) : null;
  var byDay = {};
  rows.forEach(function (x) { (byDay[x.d] = byDay[x.d] || {})[x.metric] = x; });
  var existing = {};
  (await db.query("SELECT DATE_FORMAT(obs_date, '%Y-%m-%d') AS d, source FROM weather_daily WHERE obs_date >= CURDATE() - INTERVAL ? DAY", [days - 1]))
    .forEach(function (x) { existing[x.d] = x.source; });
  var written = [], skipped = [];
  var dates = Object.keys(byDay).sort();
  for (var i = 0; i < dates.length; i++) {
    var d = dates[i], m = byDay[d], t = m.temperature;
    if (!t || t.hours < MIN_HOURS) { skipped.push({ date: d, reason: 'temperature in ' + (t ? t.hours : 0) + ' hours only' }); continue; }
    if (existing[d] && existing[d] !== 'CPS') { skipped.push({ date: d, reason: 'record from ' + existing[d] + ' kept' }); continue; }
    var rain = m.rainfall ? Math.max(0, m.rainfall.sm) : 0;
    var conditions = rain >= RAIN_MM ? 'rain'
      : m.solar && m.solar.day_av !== null && solarRef ? (m.solar.day_av >= SUNNY_SHARE * solarRef ? 'sunny' : 'cloudy') : 'cloudy';
    var vals = [conditions, r(t.mx), r(t.mn), r(t.av), m.humidity ? r(m.humidity.av) : 0, r(rain, 1)];
    if (existing[d]) {
      await db.query("UPDATE weather_daily SET conditions = ?, t_max = ?, t_min = ?, t_avg = ?, humidity = ?, rainfall = ? WHERE obs_date = ? AND source = 'CPS'", vals.concat([d]));
    } else {
      await db.query("INSERT INTO weather_daily (obs_date, conditions, t_max, t_min, t_avg, humidity, rainfall, source) VALUES (?, ?, ?, ?, ?, ?, ?, 'CPS')", [d].concat(vals));
    }
    written.push(d);
  }
  return { written: written, skipped: skipped };
}

module.exports = { update: update, MIN_HOURS: MIN_HOURS };
