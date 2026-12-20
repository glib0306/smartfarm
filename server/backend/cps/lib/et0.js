// Daily reference evapotranspiration for the farm (FAO-56 Penman-Monteith, engine reference F01) from the weather station's
// accepted readings and the daily weather record, and for the forecast days. Shared by the CPS water balance and the MES
// decision support. The farm's position: settings farm.latitude / farm.elevation_m (else map_origin_lat; else 39° N, 50 m).
var db = require('../../core/db');
var dates = require('../../core/dates');
var settings = require('../../core/settings');
var agro = require('../../core/formulas').agro;

function r(v, n) { if (v === null || v === undefined || !isFinite(v)) return null; var f = Math.pow(10, n === undefined ? 2 : n); return Math.round(v * f) / f; }
function doy(d) { var t = dates.parse(d); return Math.round((t - new Date(t.getFullYear(), 0, 0)) / 86400000); }

async function site() {
  var s = await settings.all();
  var lat = Number(s['farm.latitude'] || s.map_origin_lat);
  var el = Number(s['farm.elevation_m']);
  return {
    lat: isFinite(lat) && String(s['farm.latitude'] || s.map_origin_lat || '').trim() ? lat : 39.0,
    elevation: isFinite(el) && String(s['farm.elevation_m'] || '').trim() ? el : 50,
    source: String(s['farm.latitude'] || s.map_origin_lat || '').trim() ? 'settings' : 'default (set farm.latitude and farm.elevation_m)'
  };
}

// ------------------------------------------------------------------ daily weather with ET0 (observed + forecast)
// Station days: temperature extremes, mean humidity, wind and solar radiation from accepted readings (a day needs 18
// hours with solar readings for the radiation to count). Older days: the daily record (temperature, humidity, rain).
async function weatherDays(from, loc) {
  var station = db.num(await db.query("SELECT DATE_FORMAT(r.measured_at, '%Y-%m-%d') AS d, r.metric, MIN(r.value) AS mn, MAX(r.value) AS mx, AVG(r.value) AS av, " +
    'COUNT(DISTINCT HOUR(r.measured_at)) AS hours FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id ' +
    "WHERE s.kind = 'weather_station' AND r.quality = 'ok' AND r.metric IN ('temperature', 'humidity', 'wind_speed', 'solar') AND r.measured_at >= ? " +
    'GROUP BY d, r.metric', [from]), ['mn', 'mx', 'av', 'hours']);
  var byDay = {};
  station.forEach(function (x) { (byDay[x.d] = byDay[x.d] || {})[x.metric] = x; });
  var daily = db.num(await db.query("SELECT DATE_FORMAT(obs_date, '%Y-%m-%d') AS d, t_max, t_min, humidity, rainfall FROM weather_daily WHERE obs_date >= ? ORDER BY obs_date", [from]),
    ['t_max', 't_min', 'humidity', 'rainfall']);
  return daily.map(function (w) {
    var s = byDay[w.d] || {};
    var full = s.temperature && s.temperature.hours >= 18;
    var i = { tmax: full ? s.temperature.mx : w.t_max, tmin: full ? s.temperature.mn : w.t_min, rh_mean: s.humidity && s.humidity.hours >= 18 ? s.humidity.av : w.humidity,
      u2: s.wind_speed && s.wind_speed.hours >= 18 ? agro.windAt2m(s.wind_speed.av, 2) : null,
      rs: s.solar && s.solar.hours >= 18 ? s.solar.av * 0.0864 : null, // mean W/m2 over the day -> MJ/m2/day
      lat: loc.lat, doy: doy(w.d), elevation: loc.elevation };
    var e = agro.et0PenmanMonteith(i);
    return { date: w.d, tmax: r(i.tmax, 1), tmin: r(i.tmin, 1), rh: r(i.rh_mean, 1), u2: r(i.u2, 2), rs: r(i.rs, 2), rain: w.rainfall, et0: r(e.et0, 2), status: e.status, notes: e.notes };
  });
}
async function forecastDays(loc) {
  var fc = db.num(await db.query("SELECT DATE_FORMAT(forecast_date, '%Y-%m-%d') AS d, t_max, t_min, humidity, conditions FROM weather_forecast WHERE forecast_date > CURDATE() " +
    'ORDER BY forecast_date LIMIT 10'), ['t_max', 't_min', 'humidity']);
  return fc.map(function (w) {
    var e = agro.et0PenmanMonteith({ tmax: w.t_max, tmin: w.t_min, rh_mean: w.humidity, lat: loc.lat, doy: doy(w.d), elevation: loc.elevation });
    // the forecast has no rain amounts: no rain is assumed (conservative persistence, A02 step 2), and said so
    return { date: w.d, conditions: w.conditions, et0: r(e.et0, 2), rain: 0, status: 'ESTIMATED', notes: e.notes.concat(['rain amount not forecast: 0 mm assumed']) };
  });
}

module.exports = { site: site, weatherDays: weatherDays, forecastDays: forecastDays, doy: doy };
