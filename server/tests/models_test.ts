// Model cards and ONNX export (SAD 9.4, roadmap R6; core/modelCards.js, cps/routes/models.js, analytics/onnx_export.py),
// needs the running server and a trained yield_ml run (one is trained here when there is none, about a minute):
// node server/tests/ts-run.js server/tests/models_test.ts [port]
// Every stored model has a card; the card's checksum is the SHA-256 of the parameters as the database holds them; the five
// trained yield models (with the two tree models) are scored on held-out seasons and the best is the lowest RMSE; the ONNX
// files of the network and the ridge regression reproduce the stored models and are what the server says they are; tree
// models and users without the permission are refused.
import * as http from 'http';
import * as crypto from 'crypto';
/* eslint-disable @typescript-eslint/no-var-requires */
type Q = (sql: string, params?: unknown[]) => Promise<any>;
const db: { query: Q; pool: { end(cb: () => void): void } } = require('../backend/core/db');
/* eslint-enable @typescript-eslint/no-var-requires */

const PORT = Number(process.argv[2] || process.env.APP_PORT || 4000);
interface Res<T = any> { status: number; body: T; raw: Buffer; headers: http.IncomingHttpHeaders }
function call<T = any>(method: string, path: string, body?: unknown, token?: string): Promise<Res<T>> {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = 'Bearer ' + token;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api' + path, method, headers: h }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => { parts.push(d); });
      res.on('end', () => {
        const raw = Buffer.concat(parts);
        let j: any = null;
        try { j = JSON.parse(raw.toString('utf8')); } catch (e) { j = null; }
        resolve({ status: res.statusCode || 0, body: j, raw, headers: res.headers });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: e.message as any, raw: Buffer.alloc(0), headers: {} }));
    if (data) req.write(data);
    req.end();
  });
}
let fails = 0;
function check(label: string, ok: unknown, info?: unknown): void {
  if (!ok) fails++;
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (info !== undefined && !ok ? ' ' + JSON.stringify(info).slice(0, 500) : ''));
}
async function login(u: string): Promise<string> {
  return (await call('POST', '/auth/login', { username: u, password: '1234' })).body.token;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const admin = await login('admin');
  const farmer = await login('farmer7_1');

  // a run with the tree models (an older run has only three models)
  let ml = (await call('GET', '/cps/models/ml', null, admin)).body;
  if (!ml.run || !ml.run.validation.boosting || !ml.run.data) {
    console.log('-- training a run (about a minute)');
    await call('POST', '/cps/models/ml/train', {}, admin);
    for (let i = 0; i < 60; i++) { await wait(5000); ml = (await call('GET', '/cps/models/ml', null, admin)).body; if (!ml.training) break; }
  }
  const run = ml.run;
  check('a trained run with five models', run && ['baseline', 'ridge', 'mlp', 'forest', 'boosting'].every((k) => run.validation[k]), run && Object.keys(run.validation));
  if (!run) { finish(); return; }
  const rmse = (k: string) => run.validation[k].rmse;
  check('best = lowest held-out RMSE', Object.keys(run.validation).every((k) => rmse(run.best) <= rmse(k)), Object.keys(run.validation).map((k) => k + ' ' + rmse(k)));
  check('tree models scored per season and crop like the others', ['forest', 'boosting'].every((k) => run.validation[k].seasons.length === run.seasons.length &&
    run.validation[k].crops.rice && run.validation[k].crops.wheat));
  check('tree predictions in the sample', run.predictions.every((p: any) => typeof p.forest === 'number' && typeof p.boosting === 'number'));

  // ---------------------------------------------------------------- cards
  console.log('-- model cards');
  const c = await call('GET', '/cps/models/cards', null, admin);
  const cards: any[] = c.body.cards || [];
  const stored: any[] = await db.query("SELECT model, cultivar_id, id, SHA2(params, 256) AS sha, checksum FROM model_params m WHERE id = " +
    '(SELECT m2.id FROM model_params m2 WHERE m2.model = m.model AND m2.cultivar_id <=> m.cultivar_id ORDER BY m2.trained_at DESC, m2.id DESC LIMIT 1)');
  check('a card for every stored model in use (5 yield models + the others)', cards.length === 5 + stored.filter((s) => s.model !== 'yield_ml').length,
    cards.map((x) => x.key));
  check('each card names the run in use', stored.every((s) => cards.some((x) => x.run.run_id === s.id)), stored.map((s) => s.id));
  check('card checksum = SHA-256 of the parameters in the database', cards.every((x) => {
    const s = stored.find((r) => r.id === x.run.run_id);
    return s && x.run.checksum === s.sha && (!s.checksum || s.checksum === s.sha);
  }), cards.map((x) => [x.key, x.run.checksum.slice(0, 8)]));
  const yc = cards.filter((x) => x.model === 'yield_ml');
  check('yield cards: held-out scores equal the run\'s', yc.every((x) => x.evaluation.held_out && x.evaluation.rmse === rmse(x.key.split('.')[1])));
  check('yield cards: data range from the records (seasons, fields, input ranges)', yc.every((x) => x.data.seasons.length === run.seasons.length &&
    x.data.fields > 0 && x.data.ranges.n_applied.max >= x.data.ranges.n_applied.min));
  check('cards of models scored on their own training data say so', cards.filter((x) => x.model !== 'yield_ml').every((x) => x.evaluation.held_out === false));
  check('licences: own parameters, libraries with their licence', cards.every((x) => x.licence.model && x.licence.libraries.every((l: any) => l.licence)));
  check('the network card lists PyTorch (BSD-3-Clause)', yc.some((x) => x.key === 'yield_ml.mlp' && x.licence.libraries.some((l: any) => /PyTorch/.test(l.name) && l.licence === 'BSD-3-Clause')));
  check('only the network and ridge offer ONNX', yc.filter((x) => /ONNX/.test(x.exports.join())).map((x) => x.key).sort().join() === 'yield_ml.mlp,yield_ml.ridge');
  check('no card is stale right after training', yc.every((x) => !x.stale), yc.map((x) => x.stale));
  // the card shows the data the run learned from (stored with the run), and notices any change to the records
  const mc: { history(): Promise<any[]>; describe(rows: any[]): any } = require('../backend/core/modelCards'); // eslint-disable-line @typescript-eslint/no-var-requires
  const nowData = mc.describe(await mc.history());
  check('yield cards: ranges from the records the run learned from, with their SHA-256', yc.every((x) => /this run learned from/.test(x.data.ranges_from) &&
    x.data.records_sha256 === run.data.sha256 && x.data.ranges.spad.max === run.data.inputs.spad.max) && run.data.sha256 === nowData.sha256,
    yc.map((x) => [x.data.ranges_from, x.data.records_sha256]));
  const one = (await db.query('SELECT id, spad FROM yield_history ORDER BY id LIMIT 1'))[0];
  let editedStale: any = null;
  let restoredStale: any = 'not read';
  try {
    await db.query('UPDATE yield_history SET spad = spad + 0.1 WHERE id = ?', [one.id]);
    editedStale = ((await call('GET', '/cps/models/cards', null, admin)).body.cards || []).filter((x: any) => x.model === 'yield_ml').map((x: any) => x.stale);
  } finally {
    await db.query('UPDATE yield_history SET spad = ? WHERE id = ?', [one.spad, one.id]);
  }
  restoredStale = ((await call('GET', '/cps/models/cards', null, admin)).body.cards || []).filter((x: any) => x.model === 'yield_ml').map((x: any) => x.stale);
  check('an edited value (same number of records) makes the cards stale', editedStale.length && editedStale.every((s: any) => /values edited/.test(String(s))), editedStale);
  check('put back, the cards are current again', restoredStale.every((s: any) => s === null), restoredStale);
  check('only the best model\'s card says its error is slightly optimistic (chosen on the same seasons)',
    yc.filter((x) => /optimistic/.test(x.evaluation.method)).map((x) => x.key).join() === 'yield_ml.' + run.best, yc.map((x) => x.key + ': ' + x.evaluation.method));
  check('the forest card says bootstrap samples of the records', yc.some((x) => x.key === 'yield_ml.forest' && /bootstrap samples of the records/.test(JSON.stringify(x))));

  // ---------------------------------------------------------------- ONNX
  console.log('-- ONNX export');
  const runRow = stored.find((s) => s.model === 'yield_ml');
  for (const m of ['mlp', 'ridge']) {
    const info = (await call('GET', '/cps/models/ml/onnx?model=' + m + '&info=1', null, admin)).body;
    check(m + ': the file reproduces the stored model on all recorded seasons', info.check && info.check.rows === run.samples && info.check.max_abs_diff < 0.001, info.check);
    check(m + ': 8 inputs in the documented order, opset 13', info.input.shape[1] === 8 && info.input.order[0] === 'wheat' && info.opset === 13 && info.check.opset[0] === 13);
    check(m + ': names the parameters it was made from', info.params_checksum === runRow.sha && info.run_id === runRow.id);
    const f = await call('GET', '/cps/models/ml/onnx?model=' + m, null, admin);
    const sha = crypto.createHash('sha256').update(f.raw).digest('hex');
    check(m + ': the download is the file described (size, SHA-256 in the header)', f.status === 200 && f.raw.length === info.bytes && sha === info.onnx_sha256 &&
      f.headers['x-onnx-sha256'] === sha && /\.onnx"/.test(String(f.headers['content-disposition'])), { status: f.status, len: f.raw.length });
    check(m + ': an ONNX model (protobuf, producer pytorch)', f.raw[0] === 0x08 && f.raw.indexOf(Buffer.from('pytorch')) > 0);
  }
  // both files of the run stay cached: asking for them in turn, or several at once, does not export again
  const exports = async () => Number((await db.query("SELECT COUNT(*) AS n FROM ai_inference_log WHERE task = 'yield_onnx'"))[0].n);
  const before = await exports();
  const again = await Promise.all(['mlp', 'ridge', 'mlp', 'ridge', 'mlp'].map((m) => call('GET', '/cps/models/ml/onnx?model=' + m + '&info=1', null, admin)));
  await wait(300);
  check('both ONNX files stay cached (no new export when asked in turn or together)', again.every((r) => r.status === 200) && (await exports()) === before,
    { statuses: again.map((r) => r.status), before });
  check('tree models: no ONNX (400)', (await call('GET', '/cps/models/ml/onnx?model=forest', null, admin)).status === 400);
  check('a farmer may not export models (403)', (await call('GET', '/cps/models/ml/onnx?model=mlp', null, farmer)).status === 403);

  // ---------------------------------------------------------------- AI inference log (core/inferenceLog.js)
  console.log('-- AI inference log');
  const lastId = Number((await db.query('SELECT COALESCE(MAX(id), 0) AS id FROM ai_inference_log'))[0].id);
  const sim = await call('GET', '/cps/growth-sim?weeks=2', null, admin);
  check('a growth simulation runs the analytics engine', sim.status === 200, sim.status);
  await wait(300);
  const logged = await db.query('SELECT engine, task, ms, ok, error, in_bytes, out_bytes FROM ai_inference_log WHERE id > ? ORDER BY id', [lastId]);
  check('the run is logged with engine, task, time and sizes', logged.some((r: any) => r.engine === 'python' && r.task === 'growth_forecast' && r.ok === 1 &&
    r.ms > 0 && r.in_bytes > 100 && r.out_bytes > 100 && r.error === null), logged);
  const py: { run(c: string, d: unknown): Promise<unknown> } = require('../backend/core/python'); // eslint-disable-line @typescript-eslint/no-var-requires
  const why = await py.run('tst_no_such_command', {}).then(() => '', (e: Error) => e.message);
  await wait(300);
  const bad = await db.query("SELECT ok, error FROM ai_inference_log WHERE task = 'tst_no_such_command' ORDER BY id DESC LIMIT 1");
  check('a failed run is logged with its error, and the caller still gets the error', /unknown command/.test(why) && bad[0] && bad[0].ok === 0 && /unknown command/.test(bad[0].error),
    { why, bad });
  await db.query("DELETE FROM ai_inference_log WHERE task = 'tst_no_such_command'");
  const ailog = await call('GET', '/system/inference-log?days=1', null, admin);
  check('the server console sees the runs by task (kept 90 days)', ailog.status === 200 && ailog.body.keep_days === 90 &&
    ailog.body.tasks.some((t: any) => t.engine === 'python' && t.task === 'growth_forecast' && t.runs >= 1) && ailog.body.recent.length > 0, ailog.body);
  check('a farmer may not read the inference log (403)', (await call('GET', '/system/inference-log', null, farmer)).status === 403);
  finish();
}

function finish(): void {
  console.log(fails ? fails + ' CHECK(S) FAILED' : 'ALL MODEL CHECKS PASSED');
  db.pool.end(() => { process.exit(fails ? 1 : 0); });
}

main().catch((e) => { console.error(e); fails++; finish(); });
