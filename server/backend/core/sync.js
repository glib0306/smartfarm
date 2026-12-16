// Offline field work and its synchronisation (SAD 8, roadmap R4).
//
// A registered device records work while it has no connection and later sends it as operations:
//   { op_id: <UUID made on the device>, kind: <one of KINDS>, recorded_at: <ISO time the work was recorded>, data: {...} }
// Each operation is replayed through the same REST endpoint a connected screen uses, as the user who syncs, so the
// permissions, validation and business rules (order state machine, interlocks, locked periods ...) are the online ones and
// exist once. The replay goes to a private listener of this server on 127.0.0.1; it carries a secret of this process, and
// only such a request may state when the work was recorded (recordedAt): any other request gets the server clock.
//
// Outcome per operation (sys_sync_ops, by op_id):
//   applied   2xx: done; a repeat of the op_id gets the stored answer and changes nothing
//   rejected  4xx: refused by the farm's rules (e.g. the order was completed meanwhile); shown to the user, not retried
//   failed    5xx or no answer: may be sent again
var crypto = require('crypto');
var http = require('http');

var SECRET = crypto.randomBytes(24).toString('hex');
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
var MAX_OPS = 100;

function id(v) { var n = Number(v); if (!(n > 0 && Math.round(n) === n)) throw bad('a record ID is missing'); return n; }
function pick(d, keys) { var o = {}; keys.forEach(function (k) { if (d[k] !== undefined) o[k] = d[k]; }); return o; }
function bad(msg) { var e = new Error(msg); e.status = 400; return e; }

// what an offline client may do, and the endpoint each goes through; conflict policy in SAD 8.3
var KINDS = {
  'order.progress': { label: 'Progress on a production order', policy: 'append; refused when the order is no longer running',
    target: function (d) { return { method: 'POST', path: '/api/orders/' + id(d.order_id) + '/progress', body: pick(d, ['qty', 'hours', 'notes']) }; } },
  'order.action': { label: 'Start, pause, resume or complete a production order', policy: 'the order life cycle decides; an action no longer allowed is refused',
    target: function (d) {
      if (['start', 'pause', 'resume', 'complete'].indexOf(d.action) < 0) throw bad('order action: start, pause, resume or complete');
      return { method: 'POST', path: '/api/orders/' + id(d.order_id) + '/' + d.action,
        body: pick(d, ['comment', 'actual_qty', 'quality_result', 'worker_hours', 'machine_hours', 'material_qty']) };
    } },
  'pest.report': { label: 'Pest or disease found', policy: 'append-only observation',
    target: function (d) { return { method: 'POST', path: '/api/quality/pests', body: pick(d, ['field_id', 'pest_name', 'category', 'occurred_on', 'location_desc', 'individuals', 'damaged_area_m2']) }; } },
  'growth.survey': { label: 'Growth survey', policy: 'append-only observation (history, never overwritten)',
    target: function (d) {
      return { method: 'POST', path: '/api/cps/g/r/surveys',
        body: pick(d, ['field_id', 'survey_date', 'growth_stage', 'leaf_number', 'tiller_number', 'plant_height', 'spad', 'status', 'notes']) };
    } },
  'attendance': { label: 'Attendance', policy: 'first record of an employee and day wins; a second one is refused for the office to settle',
    target: function (d) { return { method: 'POST', path: '/api/erp/hr/r/attendance', body: pick(d, ['employee_id', 'work_date', 'status', 'hours', 'notes']) }; } }
};

/** Checks the form of an operation (not its content: the endpoint does that). Returns its target. */
function check(op, maxAgeDays, now) {
  now = now || new Date();
  if (!op || typeof op !== 'object') throw bad('an operation must be an object');
  if (!UUID.test(String(op.op_id || ''))) throw bad('op_id must be a UUID made on the device');
  var k = KINDS[op.kind];
  if (!k) throw bad('unknown kind ' + op.kind + ' (' + Object.keys(KINDS).join(', ') + ')');
  var at = new Date(op.recorded_at);
  if (!op.recorded_at || isNaN(at.getTime())) throw bad('recorded_at must be the ISO time the work was recorded');
  if (at.getTime() > now.getTime() + 5 * 60000) throw bad('recorded_at is in the future: check the clock of the device');
  if (now.getTime() - at.getTime() > maxAgeDays * 86400000) {
    var e = bad('recorded more than ' + maxAgeDays + ' days ago: enter it in the office');
    e.too_old = true;
    throw e;
  }
  return k.target(op.data || {});
}

/** When the work of this request was recorded: the device's time for a replayed operation, else now */
function recordedAt(req) {
  if (req && req.get && req.get('X-Sync-Internal') === SECRET) {
    var t = new Date(req.get('X-Sync-At'));
    if (!isNaN(t.getTime())) return t;
  }
  return new Date();
}
/** true for a request that replays an offline operation */
function isReplay(req) { return !!(req && req.get && req.get('X-Sync-Internal') === SECRET); }

// ----- the private listener the replays go to
var listener = null;
function local(app) {
  if (listener) return listener;
  listener = new Promise(function (resolve, reject) {
    var s = http.createServer(app);
    s.on('error', reject);
    s.listen(0, '127.0.0.1', function () { resolve(s.address().port); });
    s.unref();
  });
  return listener;
}

/** Sends one request to this server as the given user (their token), from the device's address. Resolves { status, body }. */
function replay(app, req, target, recorded) {
  return local(app).then(function (port) {
    return new Promise(function (resolve) {
      var data = target.body ? JSON.stringify(target.body) : null;
      var headers = { 'Content-Type': 'application/json', Authorization: req.get('Authorization') || '', 'X-Sync-Internal': SECRET,
        'X-Forwarded-For': req.ip || '' };
      if (recorded) headers['X-Sync-At'] = recorded.toISOString();
      if (data) headers['Content-Length'] = Buffer.byteLength(data);
      var r = http.request({ host: '127.0.0.1', port: port, path: target.path, method: target.method, headers: headers }, function (res) {
        var s = '';
        res.setEncoding('utf8');
        res.on('data', function (c) { s += c; });
        res.on('end', function () { var j; try { j = JSON.parse(s); } catch (e) { j = s; } resolve({ status: res.statusCode, body: j }); });
      });
      r.setTimeout(120000, function () { r.destroy(new Error('no answer')); });
      r.on('error', function (e) { resolve({ status: 0, body: { error: e.message } }); });
      if (data) r.write(data);
      r.end();
    });
  });
}

module.exports = { KINDS: KINDS, MAX_OPS: MAX_OPS, UUID: UUID, check: check, recordedAt: recordedAt, isReplay: isReplay, replay: replay };
