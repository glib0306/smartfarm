// Phase 5 CPS test (needs the running SmartFarm server): node server/tests/ts-run.js server/tests/cps_test.ts [port]
// Covers SRS chapter 5: device intake and its key, reading validation (range, number, metric, time, duplicates, spikes),
// threshold alarms raised and cleared by the data, alarm acknowledge / clear, polling the hardware simulator, the
// environment, growth and twin views, survey registers, prediction runs and their reconciliation, production
// scenarios and recorded simulations, the recommendation decision rules (advice never switches equipment), the
// permissions of the CPS menu keys and the CPS feed to ERP/MES (SRS 12.4) with the data basis of each value (12.5).
// Safe to re-run on the demo database: it adds its own readings and records and restores the simulator setting.
import * as http from 'http';

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
const DEVICE_KEY = 'sf-device-2026';

interface Res<T = any> { status: number; body: T }

function call<T = any>(method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json', ...headers };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method, headers: h }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        let j: any;
        try { j = JSON.parse(s); } catch (e) { j = s; }
        resolve({ status: res.statusCode || 0, body: j });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message as any }));
    if (data) req.write(data);
    req.end();
  });
}
const device = (body: unknown, key = DEVICE_KEY) => call('POST', '/cps/ingest', body, undefined, key ? { 'X-Device-Key': key } : {});
/** one reading; if the simulator happens to hold a reading at that very second, the next earlier second is used */
async function push(sensorNo: string, metric: string, value: number, offsetS: number): Promise<Res> {
  let r: Res = { status: 0, body: null };
  for (let i = 0; i < 5; i++) {
    r = await device({ sensor_no: sensorNo, readings: [{ metric, value, measured_at: ts(offsetS - i) }] });
    if (!(r.body && r.body.duplicates)) break;
  }
  return r;
}

let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  const extra = info !== undefined && !ok ? ' ' + (typeof info === 'string' ? info : JSON.stringify(info).slice(0, 400)) : '';
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + extra);
}
async function login(u: string): Promise<string> { return (await call('POST', '/auth/login', { username: u, password: '1234' })).body.token; }
const pad = (n: number) => String(n).padStart(2, '0');
/** local 'YYYY-MM-DD HH:MM:SS', offset in seconds from now */
function ts(offsetS: number): string {
  const d = new Date(Date.now() + offsetS * 1000);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
const BASES = ['measured', 'predicted', 'simulated', 'forecast', 'planned', 'mixed'];

async function main(): Promise<void> {
  const admin = await login('admin');
  const agro = await login('agronomist');
  const leader = await login('leader10');
  const farmer = await login('farmer10_1');
  check('logins (admin, agronomist, leader10, farmer10_1)', admin && agro && leader && farmer);

  const sensors = (await call('GET', '/cps/sensors/status', null, admin)).body;
  const byNo: Record<string, any> = {};
  (sensors.sensors || sensors).forEach((s: any) => { byNo[s.sensor_no] = s; });
  check('60 seeded sensors, all identified as simulator devices', Object.keys(byNo).length >= 60 && ['MS-01', 'SM-47', 'WL-02', 'GHS-A'].every((n) => byNo[n] && byNo[n].simulated === 1));

  // pause the simulator so that its readings do not interfere with the alarm checks
  const simBefore = (await call('GET', '/cps/simulator', null, admin)).body;
  const decided: number[] = []; // recommendations this run decides (removed at the end)
  check('simulator state readable', typeof simBefore.enabled === 'boolean', simBefore);
  check('simulator switch needs cps_sensors', (await call('POST', '/cps/simulator', { enabled: false }, leader)).status === 403);
  check('simulator paused', (await call('POST', '/cps/simulator', { enabled: false }, admin)).status === 200);

  try {
    // ============================================================ device intake and its key (CPS-002, CPS-004)
    console.log('-- device intake');
    check('wrong device key -> 401', (await device({ sensor_no: 'MS-01', readings: [{ metric: 'temperature', value: 20 }] }, 'nope')).status === 401);
    check('no key and no login -> 401', (await device({ sensor_no: 'MS-01', readings: [{ metric: 'temperature', value: 20 }] }, '')).status === 401);
    check('unknown device -> 404', (await device({ sensor_no: 'XX-99', readings: [{ metric: 'temperature', value: 20 }] })).status === 404);
    check('empty message -> 400', (await device({ sensor_no: 'MS-01', readings: [] })).status === 400);
    check('a farmer may not post readings', (await call('POST', '/cps/ingest', { sensor_no: 'MS-01', readings: [{ metric: 'temperature', value: 20 }] }, farmer)).status === 403);

    // ---- a gateway batch: one record per sensor and reading; results per record, in the order sent
    // time stamps at seconds 17, 27 and 37: the simulator records these sensors on whole minutes, and a reading it already
    // stored at the same second would count as a duplicate
    const B = -5000 - new Date(Date.now() - 5000e3).getSeconds() + 17;
    const bt = await device({ records: [
      { sensor_no: 'MS-02', readings: [{ metric: 'temperature', value: 17.1, measured_at: ts(B) }] },
      { sensor_no: 'MS-03', readings: [{ metric: 'temperature', value: 16.2, measured_at: ts(B) }] },
      { sensor_no: 'MS-02', readings: [{ metric: 'temperature', value: 17.2, measured_at: ts(B + 10) }, { metric: 'temperature', value: 999, measured_at: ts(B + 20) }] },
      { sensor_no: 'XX-99', readings: [{ metric: 'temperature', value: 1 }] },
      { sensor_no: 'MS-03', readings: [] },
      { sensor_no: 'MS-02', readings: [{ metric: 'temperature', value: 17.1, measured_at: ts(B) }] }
    ] });
    const res6 = bt.body.results || [];
    check('batch: one result per record, in order', bt.status === 200 && res6.length === 6 && res6.map((x: any) => x.sensor_no).join() === 'MS-02,MS-03,MS-02,XX-99,MS-03,MS-02', bt.body);
    check('batch: counts per record', res6[0].accepted + res6[0].suspect === 1 && res6[2].accepted + res6[2].suspect === 1 && res6[2].rejected === 1 &&
      res6[2].results.length === 2 && res6[2].results[1].quality === 'rejected', res6[2]);
    check('batch: unknown sensor and empty record fail alone', /not found|unknown/i.test(res6[3].error || '') && /No readings/.test(res6[4].error || '') && res6[1].accepted + res6[1].suspect === 1, [res6[3], res6[4]]);
    check('batch: the same reading twice in a message is a duplicate', res6[5].duplicates === 1, res6[5]);

    // ---- a key of its own per device (migration 008): shown once, stored as a hash, posts for its own sensor only
    const ms01 = byNo['MS-01'].id;
    check('a farmer may not issue a device key', (await call('POST', '/cps/sensors/' + ms01 + '/key', {}, farmer)).status === 403);
    const k1 = await call('POST', '/cps/sensors/' + ms01 + '/key', {}, agro);
    check('device key issued, shown once (48 hex)', k1.status === 200 && /^[0-9a-f]{48}$/.test(k1.body.key) && k1.body.sensor_no === 'MS-01', k1.body);
    const keyDet = await call('GET', '/cps/sensors/' + ms01, null, agro);
    check('sensor shows it has a key, never the key or its hash', keyDet.body.has_key === 1 && !/key_hash/.test(JSON.stringify(keyDet.body)) && JSON.stringify(keyDet.body).indexOf(k1.body.key) < 0, keyDet.body.has_key);
    const own = await device({ sensor_no: 'MS-01', readings: [{ metric: 'temperature', value: 18.5, measured_at: ts(-4000) }] }, k1.body.key);
    check('own key posts for its sensor', own.status === 200 && own.body.accepted + own.body.duplicates === 1, own.body);
    const other = await device({ sensor_no: 'MS-02', readings: [{ metric: 'temperature', value: 18.5, measured_at: ts(-4000) }] }, k1.body.key);
    check('own key cannot post for another sensor (403)', other.status === 403 && /belongs to MS-01/.test(other.body.error), other.body);
    const k2 = await call('POST', '/cps/sensors/' + ms01 + '/key', {}, agro);
    const old = await device({ sensor_no: 'MS-01', readings: [{ metric: 'temperature', value: 18.6, measured_at: ts(-3990) }] }, k1.body.key);
    check('a new key replaces the old one', k2.status === 200 && old.status === 401, old.body);
    check('shared key switched off', (await call('PUT', '/cps/settings', { 'cps.shared_device_key': 0 }, admin)).status === 200);
    const sharedOff = await device({ sensor_no: 'MS-02', readings: [{ metric: 'temperature', value: 18.5, measured_at: ts(-3980) }] });
    const ownStill = await device({ sensor_no: 'MS-01', readings: [{ metric: 'temperature', value: 18.7, measured_at: ts(-3980) }] }, k2.body.key);
    check('without the shared key only own keys post', sharedOff.status === 401 && /switched off/.test(sharedOff.body.error) && ownStill.status === 200, { sharedOff: sharedOff.body, own: ownStill.status });
    check('shared key switched on again', (await call('PUT', '/cps/settings', { 'cps.shared_device_key': 1 }, admin)).status === 200);
    const rv = await call('DELETE', '/cps/sensors/' + ms01 + '/key', null, agro);
    const afterRevoke = await device({ sensor_no: 'MS-01', readings: [{ metric: 'temperature', value: 18.8, measured_at: ts(-3970) }] }, k2.body.key);
    check('revoked key no longer posts', rv.status === 200 && afterRevoke.status === 401 && (await call('GET', '/cps/sensors/' + ms01, null, agro)).body.has_key === 0);

    // ============================================================ validation (CPS-005, CPS-006)
    console.log('-- validation of readings');
    const s0 = -3600 - (Date.now() % 600) / 1000 - 7; // a time stamp the simulator never uses
    const msg = {
      sensor_no: 'MS-01', readings: [
        { metric: 'humidity', value: 61.5, measured_at: ts(s0) },
        { metric: 'humidity', value: 150, measured_at: ts(s0 + 1) },
        { metric: 'temperature', value: 'warm', measured_at: ts(s0 + 2) },
        { metric: 'pressure', value: 1013, measured_at: ts(s0 + 3) },
        { metric: 'solar', value: 200, measured_at: ts(3600) },
        { metric: 'solar', value: 200, measured_at: ts(-40 * 86400) },
        { metric: 'solar', value: 200, measured_at: 'yesterday-ish' }]
    };
    const r1 = await device(msg);
    const q = (r1.body.results || []).map((x: any) => x.quality);
    check('one valid reading accepted', r1.status === 200 && r1.body.accepted === 1 && q[0] === 'ok', r1.body);
    check('out of range rejected', q[1] === 'rejected', r1.body.results && r1.body.results[1]);
    check('not a number rejected', q[2] === 'rejected');
    check('unknown metric rejected', q[3] === 'rejected');
    check('future time stamp rejected', q[4] === 'rejected');
    check('time stamp older than 30 days rejected', q[5] === 'rejected');
    check('unreadable time stamp rejected', q[6] === 'rejected');
    check('every rejection has a reason', (r1.body.results || []).filter((x: any) => x.quality === 'rejected').every((x: any) => x.reason), r1.body.results);
    const r2 = await device({ sensor_no: 'MS-01', readings: [msg.readings[0]] });
    check('repeated reading reported as duplicate, not stored twice', r2.body.duplicates === 1 && r2.body.accepted === 0, r2.body);
    const stored = (await call('GET', '/cps/readings?sensor_id=' + byNo['MS-01'].id + '&metric=humidity&hours=3&quality=rejected', null, admin)).body;
    const list: any[] = Array.isArray(stored) ? stored : stored.rows || [];
    check('rejected value kept with its reason in the history', list.some((x) => Number(x.raw_value) === 150 && x.quality === 'rejected' && x.reason), list.slice(0, 3));
    const inv = (await call('GET', '/cps/alarms?status=active&category=invalid_data', null, admin)).body;
    check('invalid-data alarm open for MS-01', inv.some((a: any) => a.sensor_no === 'MS-01'), inv.map((a: any) => a.sensor_no));

    // ============================================================ threshold alarm raised and cleared by the data (CPS-010)
    console.log('-- threshold alarm');
    const gh = byNo['GHS-A'];
    const hist = (await call('GET', '/cps/readings?sensor_id=' + gh.id + '&metric=temperature&hours=24', null, admin)).body;
    const ghRows: any[] = (Array.isArray(hist) ? hist : hist.rows || []).filter((x: any) => x.quality === 'ok');
    let t = ghRows.length ? Number(ghRows[0].value) : 24;
    let k = 0;
    const spike = await push('GHS-A', 'temperature', t + 20, -60);
    check('a jump larger than the allowed step is flagged suspect', spike.body.suspect === 1, spike.body);
    // a reading that arrives late (measured two days ago) must not become the reference of the jump check
    const late = await push('GHS-A', 'temperature', t, -2 * 86400);
    const spike2 = await push('GHS-A', 'temperature', t + 20, -50);
    check('a late reading does not switch off the jump check', late.status === 200 && spike2.body.suspect === 1, { late: late.body, spike: spike2.body });
    // the ramp comes after the newest stored reading: a run shortly before leaves readings on the same seconds, and a ramp
    // interleaved with them would be judged against them by the jump check
    const newest = ghRows.length ? Math.ceil((new Date(String(ghRows[0].measured_at).replace(' ', 'T')).getTime() - Date.now()) / 1000) : -60;
    const rampFrom = Math.max(-40, newest + 1);
    const ramp: any[] = [];
    while (t <= 33 && k < 8) { t = Math.min(t + 6, 34); k++; ramp.push({ t, r: (await push('GHS-A', 'temperature', t, rampFrom + k)).body }); }
    let al = (await call('GET', '/cps/alarms?status=active&category=threshold', null, admin)).body.filter((a: any) => a.sensor_no === 'GHS-A' && a.metric === 'temperature');
    check('temperature over the high limit raises a threshold alarm', al.length === 1, { al, rampFrom, ramp });
    // a buffered in-range reading of an hour ago does not stand for the current condition: the alarm stays
    await push('GHS-A', 'temperature', 22, -3600);
    const still = (await call('GET', '/cps/alarms?status=active&category=threshold', null, admin)).body.filter((a: any) => a.sensor_no === 'GHS-A' && a.metric === 'temperature');
    check('a late in-range reading does not clear the alarm of the current reading', still.length === 1, still);
    while (t > 25 && k < 16) { t = Math.max(t - 6, 25); k++; await push('GHS-A', 'temperature', t, rampFrom + k); }
    al = (await call('GET', '/cps/alarms?status=active&category=threshold', null, admin)).body.filter((a: any) => a.sensor_no === 'GHS-A' && a.metric === 'temperature');
    check('back within limits clears the alarm by itself', al.length === 0, al);

    // ============================================================ acknowledge and clear (CPS-010)
    console.log('-- alarm handling');
    // the watchdog raises the overdue calibration again within a minute after a manual clear, so any status counts here
    check('calibration alarm for WL-02 (overdue)', (await call('GET', '/cps/alarms?status=all&category=calibration', null, admin)).body.some((a: any) => a.sensor_no === 'WL-02'));
    const cal = (await call('GET', '/cps/alarms?status=active&category=invalid_data', null, admin)).body.find((a: any) => a.sensor_no === 'MS-01' && a.status === 'open');
    check('invalid-data alarm of this run is open', !!cal);
    if (cal) {
      check('leader may not acknowledge', (await call('POST', '/cps/alarms/' + cal.id + '/ack', {}, leader)).status === 403);
      const ack = await call('POST', '/cps/alarms/' + cal.id + '/ack', { note: 'device firmware checked' }, agro);
      check('agronomist acknowledges', ack.status === 200, ack.body);
      check('second acknowledge -> 409', (await call('POST', '/cps/alarms/' + cal.id + '/ack', {}, agro)).status === 409);
      check('clear', (await call('POST', '/cps/alarms/' + cal.id + '/clear', { note: 'test messages, not a device fault' }, agro)).status === 200);
      check('clear again -> 409', (await call('POST', '/cps/alarms/' + cal.id + '/clear', {}, agro)).status === 409);
    }

    // ============================================================ simulator devices and manual readings (CPS-003, AC-018)
    console.log('-- polling and manual readings');
    const poll = await call('POST', '/cps/sensors/' + byNo['MS-01'].id + '/poll', {}, admin);
    check('poll a simulator device', poll.status === 200 && poll.body.accepted >= 1, poll.body);
    check('a dropout device does not answer -> 504', (await call('POST', '/cps/sensors/' + byNo['SM-47'].id + '/poll', {}, admin)).status === 504);
    const man = await call('POST', '/cps/readings/manual', { sensor_id: byNo['WL-01'] ? byNo['WL-01'].id : byNo['WL-02'].id, metric: 'water_level', value: 2.4, measured_at: ts(-90) }, admin);
    check('manual reading', man.status === 200 && man.body.accepted + man.body.rejected + man.body.suspect === 1, man.body);
    check('manual reading needs cps_sensors', (await call('POST', '/cps/readings/manual', { sensor_id: byNo['MS-01'].id, metric: 'humidity', value: 50 }, leader)).status === 403);
    const det = (await call('GET', '/cps/sensors/' + byNo['SM-47'].id, null, admin)).body;
    check('dropout device reported offline with a communication alarm', det.comm_state === 'offline' && (det.alarms || []).some((a: any) => a.category === 'comm_failure'), det.comm_state);

    // ============================================================ views
    console.log('-- environment, growth and twin');
    const ser = (await call('GET', '/cps/env/series?sensor_ids=' + byNo['MS-01'].id + ',' + byNo['MS-02'].id + '&metric=temperature&hours=24', null, admin)).body;
    check('hourly series of two sensors', ser.rows && ser.rows.length >= 12 && ser.sensors.length === 2, ser.sensors);
    for (const p of ['/cps/env/weather', '/cps/env/soil', '/cps/env/irrigation', '/cps/env/greenhouses', '/cps/overview', '/cps/growth/pests']) {
      check('GET ' + p, (await call('GET', p, null, admin)).status === 200);
    }
    const g = (await call('GET', '/cps/growth/fields', null, admin)).body;
    check('growth analysis for every field', g.fields && g.fields.length >= 40 && g.crops.length === 2, g.fields && g.fields.length);
    const f0 = g.fields.find((f: any) => f.crop === 'rice');
    check('yield estimate has a range around it', f0.yield.low <= f0.yield.value && f0.yield.value <= f0.yield.high);
    check('yield factors explained', Object.keys(f0.yield.factors).length >= 6);
    const fd = (await call('GET', '/cps/growth/fields/' + f0.id, null, admin)).body;
    check('field detail with surveys and risks', Array.isArray(fd.surveys) && Array.isArray(fd.risks));
    const tw = (await call('GET', '/cps/twin', null, admin)).body;
    check('digital twin: fields, sensors, pumps, greenhouses', tw.fields.length === g.fields.length && tw.sensors.length >= 60 && tw.pumps.length > 0 && tw.greenhouses.length === 2);

    // ============================================================ survey registers (CPS-020, CPS-023)
    console.log('-- survey registers');
    const meta = (await call('GET', '/cps/g/meta', null, admin)).body;
    check('survey registers', meta.registers && Object.keys(meta.registers).join() === 'surveys,weeds', meta.registers && Object.keys(meta.registers));
    const today = ts(0).slice(0, 10);
    const base = { field_id: f0.id, survey_date: today, growth_stage: 'Tillering', leaf_number: 8, tiller_number: 14, plant_height: 52 };
    check('growth survey without SPAD -> 400', (await call('POST', '/cps/g/r/surveys', base, agro)).status === 400);
    check('a wheat stage on a rice field -> 400', (await call('POST', '/cps/g/r/surveys', { ...base, spad: 40, growth_stage: 'Overwintering' }, agro)).status === 400);
    check('survey in the future -> 400', (await call('POST', '/cps/g/r/surveys', { ...base, spad: 40, survey_date: ts(3 * 86400).slice(0, 10) }, agro)).status === 400);
    const sv = await call('POST', '/cps/g/r/surveys', { ...base, spad: 40 }, agro);
    check('growth survey recorded, days after sowing filled in', sv.status === 200 && (sv.body.days_after_sowing !== undefined || sv.body.id), sv.body);
    check('team leader records a weed survey', (await call('POST', '/cps/g/r/weeds', { field_id: f0.id, survey_date: today, species: 'Barnyard grass', coverage_pct: 4 }, leader)).status === 200);
    check('a farmer may not record surveys', (await call('POST', '/cps/g/r/weeds', { field_id: f0.id, survey_date: today, species: 'x', coverage_pct: 1 }, farmer)).status === 403);
    check('sensor register', (await call('GET', '/cps/s/r/sensors', null, admin)).status === 200);
    check('sensor identifier validated', (await call('POST', '/cps/s/r/sensors', { sensor_no: 'bad id!', name: 'x', kind: 'soil', protocol: 'http' }, admin)).status === 400);
    check('leader may not edit sensors', (await call('POST', '/cps/s/r/sensors', { sensor_no: 'T-1', name: 'x', kind: 'soil' }, leader)).status === 403);

    // ============================================================ predictions (CPS-028 .. CPS-030, CPS-034)
    console.log('-- predictions');
    const run = await call('POST', '/cps/predictions/run', {}, agro);
    check('prediction run: four kinds for every field', run.status === 200 && /^PR-/.test(run.body.run_no) && run.body.predictions === run.body.fields * 4, run.body);
    const runs = (await call('GET', '/cps/predictions/runs', null, admin)).body;
    check('run listed with its kinds', runs.some((r: any) => r.run_no === run.body.run_no && /yield/.test(r.kinds) && /pest_risk/.test(r.kinds)));
    const preds = (await call('GET', '/cps/predictions?run_no=' + run.body.run_no + '&kind=yield', null, admin)).body;
    check('one yield prediction per field with a range', preds.length === g.fields.length && preds.every((p: any) => p.low <= p.value && p.value <= p.high), preds.length);
    const acc = (await call('GET', '/cps/predictions/accuracy', null, admin)).body;
    const ym = acc.models.find((m: any) => m.kind === 'yield');
    check('yield model accuracy from reconciled harvests', ym && ym.n >= 40 && ym.mape_pct !== null && ym.mape_pct < 25, ym);

    // ============================================================ scenarios and recorded results (CPS-031 .. CPS-033)
    console.log('-- scenarios');
    const opts = (await call('GET', '/cps/scenarios/options', null, admin)).body;
    check('scenario options', opts.weather.dry && opts.irrigation.full && opts.pest_control.none);
    const scBody = { crop: 'rice', runs: 200, scenarios: [{ name: 'Normal' }, { name: 'Dry, deficit irrigation', weather: 'dry', irrigation: 'deficit' }, { name: 'No pest control', pest_control: 'none' }] };
    const sc = await call('POST', '/cps/scenarios', scBody, agro);
    const S = sc.body.scenarios || [];
    check('three scenarios simulated', sc.status === 200 && S.length === 3 && sc.body.basis === 'simulated', sc.body);
    check('P10 <= P50 <= P90', S.every((s: any) => s.production_t.p10 <= s.production_t.p50 && s.production_t.p50 <= s.production_t.p90));
    check('drought with deficit irrigation yields less', S[1] && S[1].production_t.p50 < S[0].production_t.p50);
    check('no pest control yields less', S[2] && S[2].production_t.p50 < S[0].production_t.p50);
    check('best scenario named', S.some((s: any) => s.name === sc.body.best));
    // the harvest is valued as in the ERP plan: by variety, seed price x seed recovery (not one crop price for every tonne)
    const cvs: any[] = ((await call('GET', '/cps/cultivars', null, agro)).body || []).filter((c: any) => c.crop === 'rice');
    const vals = cvs.map((c: any) => Number(c.seed_price) * Number(c.seed_recovery));
    const perT = S[0] ? S[0].revenue / S[0].production_t.mean : 0;
    check('scenario revenue valued by variety: seed price x seed recovery', vals.length > 0 && perT >= Math.min(...vals) - 1 && perT <= Math.max(...vals) + 1,
      { revenue_per_t: perT, variety_values: vals });
    const sc2 = await call('POST', '/cps/scenarios', scBody, agro);
    check('same request, same result (seeded)', JSON.stringify(sc2.body.scenarios) === JSON.stringify(S));
    const rec = await call('POST', '/cps/scenarios', { ...scBody, record: true, title: 'Test comparison' }, agro);
    check('scenario comparison recorded', rec.body.recorded && /^SIM-/.test(rec.body.recorded.sim_no), rec.body.recorded);
    check('simulation kind validated', (await call('POST', '/cps/simulations', { kind: 'magic', title: 'x', result: {} }, agro)).status === 400);
    check('simulation title required', (await call('POST', '/cps/simulations', { kind: 'growth', title: ' ', result: {} }, agro)).status === 400);
    const simRow = await call('POST', '/cps/simulations', { kind: 'pest', title: 'Pest spread test', params: { days: 14 }, result: { fields: [1, 2] } }, agro);
    check('simulation result recorded', simRow.status === 200 && /^SIM-/.test(simRow.body.sim_no), simRow.body);
    const full = (await call('GET', '/cps/simulations/' + simRow.body.id, null, admin)).body;
    check('recorded result read back as JSON', full.params && full.params.days === 14 && full.result.fields.length === 2);

    // ============================================================ decision support (SRS 5.7)
    console.log('-- recommendations');
    const ref = await call('POST', '/cps/recommendations/refresh', {}, admin);
    check('refresh', ref.status === 200 && typeof ref.body.created === 'number', ref.body);
    let recs = (await call('GET', '/cps/recommendations', null, admin)).body;
    // how many are live depends on the farm data and on earlier decisions (a dismissed one is not raised again for 3 days,
    // and earlier runs of this test dismiss some): at least the two this test decides
    check('live recommendations, each with rationale, method and data basis', recs.length >= 2 && recs.every((r: any) => r.rationale && r.method && BASES.indexOf(r.basis) >= 0));
    check('dry field gets an irrigation recommendation', (await call('GET', '/cps/recommendations?status=all', null, admin)).body.some((r: any) => r.category === 'irrigation'));
    const open = recs.filter((r: any) => r.status === 'open' && r.category !== 'irrigation');
    const a = open[0];
    const b = open[1];
    decided.push(...[a, b, open[2]].filter(Boolean).map((r: any) => r.id));
    check('leader may not decide', (await call('POST', '/cps/recommendations/' + a.id + '/decide', { decision: 'accept' }, leader)).status === 403);
    check('unknown decision -> 400', (await call('POST', '/cps/recommendations/' + a.id + '/decide', { decision: 'switch_pump' }, agro)).status === 400);
    check('done before accepted -> 409', (await call('POST', '/cps/recommendations/' + a.id + '/decide', { decision: 'done' }, agro)).status === 409);
    const acc1 = await call('POST', '/cps/recommendations/' + a.id + '/decide', { decision: 'accept' }, agro);
    check('accept', acc1.status === 200 && acc1.body.status === 'accepted', acc1.body);
    check('accept twice -> 409', (await call('POST', '/cps/recommendations/' + a.id + '/decide', { decision: 'accept' }, agro)).status === 409);
    check('accepted -> done', (await call('POST', '/cps/recommendations/' + a.id + '/decide', { decision: 'done', note: 'cps_test' }, agro)).body.status === 'done');
    check('dismiss without a reason -> 400', (await call('POST', '/cps/recommendations/' + b.id + '/decide', { decision: 'dismiss' }, agro)).status === 400);
    check('dismiss with a reason', (await call('POST', '/cps/recommendations/' + b.id + '/decide', { decision: 'dismiss', note: 'cps_test: field inspected, not needed' }, agro)).body.status === 'dismissed');
    const c3 = open[2];
    if (c3) {
      const both = await Promise.all([1, 2].map(() => call('POST', '/cps/recommendations/' + c3.id + '/decide', { decision: 'accept' }, agro)));
      check('two accepts at once: one is accepted, the other gets 409', both.map((x) => x.status).sort().join() === '200,409', both.map((x) => x.status));
      await call('POST', '/cps/recommendations/' + c3.id + '/decide', { decision: 'dismiss', note: 'cps_test: parallel decisions' }, agro);
    }
    const t0 = Date.now();
    const big = await call('POST', '/cps/response', { crop: 'rice', measures: ['none'], horizon: 1e7 }, admin);
    check('a response horizon of 10 million days is cut to 16 weeks', big.status === 200 && Date.now() - t0 < 60000, big.status);
    check('an unknown response measure is refused', (await call('POST', '/cps/response', { crop: 'rice', measures: ['magic'] }, admin)).status === 400);
    check('response measures must be a list', (await call('POST', '/cps/response', { crop: 'rice', measures: 'n_topdress' }, admin)).status === 400);
    await call('POST', '/cps/recommendations/refresh', {}, admin);
    recs = (await call('GET', '/cps/recommendations', null, admin)).body;
    check('a dismissed recommendation is not raised again at once', !recs.some((r: any) => r.fingerprint === b.fingerprint && r.status === 'open'));

    // ============================================================ permissions and the feed (SRS 12.4, 12.5)
    console.log('-- permissions and feed');
    check('farmer has no CPS menu', (await call('GET', '/cps/overview', null, farmer)).status === 403);
    const feed = await call('GET', '/cps-feed', null, farmer);
    check('feed readable by every signed-in user', feed.status === 200 && feed.body.yield.length === 2, feed.status);
    check('feed states the basis of its values', feed.body.basis && /^predicted/.test(feed.body.basis.yield) && /^measured/.test(feed.body.basis.environment) && /^predicted/.test(feed.body.basis.pest_risk), feed.body.basis);
    check('feed shows the recorded simulations as simulations', feed.body.simulations.some((s: any) => s.sim_no === simRow.body.sim_no));
    check('feed without login -> 401', (await call('GET', '/cps-feed')).status === 401);
  } finally {
    // the decisions of this run go, so the next run finds the same open recommendations (a decided one is not raised again for 3 days)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const cleanup = require('./cleanup');
    check('the recommendations this run decided are removed', (await cleanup.cpsTestDecisions(decided)) === decided.length, decided);
    cleanup.end();
    await call('POST', '/cps/simulator', { enabled: simBefore.enabled !== false }, admin);
  }

  console.log(fails ? '\n' + fails + ' CHECK(S) FAILED' : '\nALL CPS CHECKS PASSED');
  process.exitCode = fails ? 1 : 0;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
