// Daily weather from the weather station (server/backend/cps/lib/weatherDaily.js): node server/tests/ts-run.js server/tests/weather_daily_test.ts
// Works on the farm database without a server. It takes yesterday's imported record away, lets the job build it from the station's
// readings, compares every figure with the readings themselves, runs the job again (update, no second row), checks that records
// from elsewhere are kept, and puts the original record back at the end.
/* eslint-disable @typescript-eslint/no-var-requires */
const db: { query(sql: string, p?: unknown[]): Promise<any>; pool: { end(cb: () => void): void } } = require('../backend/core/db');
const weather: { update(days: number): Promise<{ written: string[]; skipped: Array<{ date: string; reason: string }> }>; MIN_HOURS: number } =
  require('../backend/cps/lib/weatherDaily');
/* eslint-enable @typescript-eslint/no-var-requires */

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK   ' : 'FAIL ') + label + (ok || info === undefined ? '' : ' ' + JSON.stringify(info).slice(0, 300)));
}
const near = (a: number, b: number, tol = 0.011): boolean => Math.abs(Number(a) - Number(b)) <= tol;

(async () => {
  const day = (await db.query("SELECT DATE_FORMAT(CURDATE() - INTERVAL 1 DAY, '%Y-%m-%d') AS d"))[0].d as string;
  const original = (await db.query("SELECT * FROM weather_daily WHERE obs_date = ?", [day]))[0];
  const stats = (await db.query("SELECT r.metric, MIN(r.value) AS mn, MAX(r.value) AS mx, AVG(r.value) AS av, SUM(r.value) AS sm, COUNT(DISTINCT HOUR(r.measured_at)) AS hours " +
    "FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id WHERE s.kind = 'weather_station' AND s.status <> 'retired' AND r.quality = 'ok' " +
    "AND DATE(r.measured_at) = ? AND r.metric IN ('temperature', 'humidity', 'rainfall') GROUP BY r.metric", [day])) as Array<Record<string, any>>;
  const m: Record<string, any> = {};
  stats.forEach((x) => { m[x.metric] = x; });
  if (!m.temperature || Number(m.temperature.hours) < weather.MIN_HOURS) {
    console.log('SKIP the station has readings in too few hours of ' + day + ' to build the day (' + (m.temperature ? m.temperature.hours : 0) + ')');
  } else {
    try {
      // an imported record is kept
      let r = await weather.update(2);
      check('a record from the import is kept', original && original.source !== 'CPS' ? r.skipped.some((x) => x.date === day && /kept/.test(x.reason)) && r.written.indexOf(day) < 0 : true, r);
      // without it, the job builds the day from the readings
      await db.query('DELETE FROM weather_daily WHERE obs_date = ?', [day]);
      r = await weather.update(2);
      const built = (await db.query('SELECT * FROM weather_daily WHERE obs_date = ?', [day]))[0];
      check('the day is built from the station readings (source CPS)', r.written.indexOf(day) >= 0 && built && built.source === 'CPS', { r, built });
      check('temperature: lowest, highest and mean of the readings', built && near(built.t_min, m.temperature.mn) && near(built.t_max, m.temperature.mx) && near(built.t_avg, m.temperature.av),
        { built, readings: m.temperature });
      const rain = m.rainfall ? Math.max(0, Number(m.rainfall.sm)) : 0;
      check('rainfall: the sum of the readings; humidity: their mean', built && near(built.rainfall, rain, 0.051) && (!m.humidity || near(built.humidity, m.humidity.av)),
        { built, rain, humidity: m.humidity && m.humidity.av });
      check('conditions follow the rule (rain from 1 mm)', built && (rain >= 1 ? built.conditions === 'rain' : ['sunny', 'cloudy'].indexOf(built.conditions) >= 0), built && built.conditions);
      // a second run updates the record instead of adding another
      await weather.update(2);
      const n = (await db.query('SELECT COUNT(*) AS n FROM weather_daily WHERE obs_date = ?', [day]))[0].n;
      check('a second run updates the same record', Number(n) === 1, n);
      // a day with readings in too few hours is not built
      const thin = await weather.update(60);
      check('days with readings in fewer than ' + weather.MIN_HOURS + ' hours are skipped with the reason', thin.skipped.every((x) => /hours only|kept/.test(x.reason)), thin.skipped.slice(0, 3));
    } finally {
      await db.query('DELETE FROM weather_daily WHERE obs_date = ?', [day]);
      if (original) {
        const cols = Object.keys(original).filter((k) => k !== 'id');
        await db.query('INSERT INTO weather_daily (' + cols.join(', ') + ') VALUES (?)', [cols.map((k) => original[k])]);
      }
    }
  }
  console.log(fails ? fails + ' CHECK(S) FAILED' : 'ALL WEATHER CHECKS PASSED');
  db.pool.end(() => process.exit(fails ? 1 : 0));
})().catch((e: Error) => { console.log('FAIL ' + e.message); process.exit(1); });

export {}; // a module of its own, so its names do not clash with the other tests
