// Offline field clients (SAD 8, roadmap R4), mounted at /api/sync. Every call needs the user's sign-in; pull and push also
// need a registered device (X-Sync-Device: its ID, X-Sync-Key: its key).
//   POST /devices               register this device (any signed-in user); the key is shown once
//   GET  /devices               registered devices with their last synchronisation (system)
//   POST /devices/:id/revoke    the device may not synchronise any more (system)
//   GET  /kinds                 the operations an offline client can record, with their conflict policy
//   GET  /pull                  what the user needs in the field: their orders, fields and the forms they may fill in
//   POST /push                  { ops: [...] } applies the operations in order; the answer has one result per operation
//   GET  /ops                   the synchronisation log (system)
// writes: sys_sync_devices, sys_sync_ops
var express = require('express');
var crypto = require('crypto');
var db = require('../core/db');
var auth = require('../core/auth');
var h = require('../core/http');
var settings = require('../core/settings');
var dates = require('../core/dates');
var sync = require('../core/sync');

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function uuid() {
  var b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  var x = b.toString('hex');
  return x.slice(0, 8) + '-' + x.slice(8, 12) + '-' + x.slice(12, 16) + '-' + x.slice(16, 20) + '-' + x.slice(20);
}
function addDays(n) { return dates.ymd(dates.addDays(new Date(), n)); }

module.exports = function (app) {
  var router = express.Router();

  // ---------------------------------------------------------------- devices
  router.post('/devices', h.wrap(async function (req, res) {
    var b = req.body || {};
    var name = String(b.name || '').trim();
    if (name.length < 2 || name.length > 80) throw h.fail(400, 'Give the device a name (2 .. 80 characters), e.g. "Tablet team 7"');
    var deviceId = uuid();
    var key = crypto.randomBytes(24).toString('hex');
    await db.query('INSERT INTO sys_sync_devices (id, name, platform, key_hash, registered_by, registered_at) VALUES (?, ?, ?, ?, ?, NOW())',
      [deviceId, name, b.platform ? String(b.platform).slice(0, 160) : null, sha(key), req.user.id]);
    res.json({ device_id: deviceId, key: key, name: name, note: 'Keep the key on the device: it is not shown again.' });
  }));

  router.get('/devices', auth.requireMenu('system'), h.wrap(async function (req, res) {
    res.json(db.num(await db.query('SELECT d.id, d.name, d.platform, d.registered_at, d.last_sync_at, d.revoked_at, r.full_name AS registered_by_name, ' +
      'l.full_name AS last_user_name, (SELECT COUNT(*) FROM sys_sync_ops o WHERE o.device_id = d.id) AS ops, ' +
      "(SELECT COUNT(*) FROM sys_sync_ops o WHERE o.device_id = d.id AND o.status = 'rejected') AS rejected " +
      'FROM sys_sync_devices d LEFT JOIN users r ON r.id = d.registered_by LEFT JOIN users l ON l.id = d.last_user_id ORDER BY d.registered_at DESC'), ['ops', 'rejected']));
  }));

  router.post('/devices/:id/revoke', auth.requireMenu('system'), h.wrap(async function (req, res) {
    var r = await db.query('UPDATE sys_sync_devices SET revoked_at = NOW(), revoked_by = ? WHERE id = ? AND revoked_at IS NULL', [req.user.id, req.params.id]);
    if (!r.affectedRows) throw h.fail(404, 'Device not found or already revoked');
    res.json({ ok: true });
  }));

  router.get('/kinds', function (req, res) {
    var out = {};
    Object.keys(sync.KINDS).forEach(function (k) { out[k] = { label: sync.KINDS[k].label, policy: sync.KINDS[k].policy }; });
    res.json(out);
  });

  // ---------------------------------------------------------------- the device itself
  var device = h.wrap(async function (req, res, next) {
    var did = String(req.get('X-Sync-Device') || '');
    var key = String(req.get('X-Sync-Key') || '');
    var d = sync.UUID.test(did) ? await db.one('SELECT * FROM sys_sync_devices WHERE id = ?', [did]) : null;
    var ok = d && key && crypto.timingSafeEqual(Buffer.from(sha(key)), Buffer.from(d.key_hash));
    if (!ok) throw h.fail(401, 'This device is not registered for offline work (or its key is wrong): register it again', { device: 'unknown' });
    if (d.revoked_at) throw h.fail(403, 'This device was withdrawn from offline work on ' + String(d.revoked_at).slice(0, 10), { device: 'revoked' });
    req.syncDevice = d;
    next();
  });

  // what the user needs in the field, through the same endpoints the screens use (their permissions apply)
  router.get('/pull', device, h.wrap(async function (req, res) {
    var get = function (path) { return sync.replay(app, req, { method: 'GET', path: path }, null); };
    var section = function (r, fn) { return r.status === 200 ? fn(r.body) : { unavailable: r.status === 403 ? 'not permitted' : 'error ' + r.status }; };
    var trimMeta = function (meta, reg) {
      var g = meta.registers[reg];
      if (!g) return { unavailable: 'not available' };
      var refs = g.columns.filter(function (c) { return c.type === 'ref'; }).map(function (c) { return c.ref; });
      var options = {};
      refs.forEach(function (k) { options[k] = meta.options[k] || []; });
      return { label: g.label, note: g.note, columns: g.columns.filter(function (c) { return c.form !== false; }), options: options, create: g.create };
    };
    var r = await Promise.all([
      get('/api/orders?from=' + addDays(-1) + '&to=' + addDays(3)),
      get('/api/orders/options'),
      get('/api/quality/pests'),
      get('/api/cps/g/meta'),
      get('/api/erp/hr/meta')
    ]);
    if (r[0].status === 401) throw h.fail(401, 'Sign in again');
    await db.query('UPDATE sys_sync_devices SET last_sync_at = NOW(), last_user_id = ? WHERE id = ?', [req.user.id, req.syncDevice.id]);
    res.json({
      at: new Date().toISOString(), device: { id: req.syncDevice.id, name: req.syncDevice.name },
      user: { id: req.user.id, username: req.user.username, full_name: req.user.full_name, role: req.user.role },
      max_age_days: await settings.num('sync.max_age_days', 7),
      kinds: Object.keys(sync.KINDS),
      orders: section(r[0], function (b) { return b.orders.filter(function (o) { return ['cancelled', 'completed', 'draft', 'pending'].indexOf(o.status) < 0; }); }),
      fields: section(r[1], function (b) { return b.fields; }),
      pest_catalog: section(r[2], function (b) { return b.catalog; }),
      survey: section(r[3], function (b) { return trimMeta(b, 'surveys'); }),
      attendance: section(r[4], function (b) { return trimMeta(b, 'attendance'); })
    });
  }));

  router.post('/push', device, h.wrap(async function (req, res) {
    var ops = (req.body && req.body.ops) || [];
    if (!Array.isArray(ops) || !ops.length) throw h.fail(400, 'ops: a list of operations');
    if (ops.length > sync.MAX_OPS) throw h.fail(400, 'At most ' + sync.MAX_OPS + ' operations at a time');
    var maxAge = await settings.num('sync.max_age_days', 7);
    var dev = req.syncDevice;
    // an operation still 'applying' after 10 minutes was interrupted (the server stopped between applying it and
    // recording the outcome): whether it took effect is not known, so it is not applied again
    // Found with a plain read (no locks), then settled one row at a time by its key: every statement locks a single row, so
    // pushes that come together cannot deadlock here (a single bulk update of the whole log did, and its push failed with a 500)
    var STUCK = "status = 'applying' AND received_at < NOW(3) - INTERVAL 10 MINUTE";
    var stuck = await db.query('SELECT op_id FROM sys_sync_ops WHERE ' + STUCK + ' ORDER BY op_id LIMIT 500');
    for (var s = 0; s < stuck.length; s++) {
      await db.query("UPDATE sys_sync_ops SET status = 'unknown', error = 'Interrupted while being applied: check in the office whether it took effect', " +
        'finished_at = NOW(3) WHERE op_id = ? AND ' + STUCK, [stuck[s].op_id]);
    }
    var results = [];
    for (var i = 0; i < ops.length; i++) results.push(await apply(ops[i]));

    async function apply(op) {
      var opId = op && String(op.op_id || '');
      var target;
      try { target = sync.check(op, maxAge); } catch (e) {
        if (!sync.UUID.test(opId)) return { op_id: opId || null, status: 'rejected', http_status: 400, error: e.message };
        target = { error: e.message };
      }
      var old = await db.one('SELECT * FROM sys_sync_ops WHERE op_id = ?', [opId]);
      if (old) {
        if (old.device_id !== dev.id) return { op_id: opId, status: 'rejected', http_status: 409, error: 'This operation ID was sent by another device' };
        if (old.user_id !== req.user.id) return { op_id: opId, status: 'rejected', http_status: 409, error: 'This operation ID was sent by another user' };
        if (old.status === 'applied' || old.status === 'rejected' || old.status === 'unknown') {
          return { op_id: opId, status: old.status, http_status: old.http_status, error: old.error, result: old.result ? JSON.parse(old.result) : null, duplicate: true };
        }
        if (old.status === 'applying') return { op_id: opId, status: 'pending', error: 'Still being applied; send it again later' };
        // only one push may take a failed operation up again (two tabs or two syncs at once)
        var claimed = await db.query("UPDATE sys_sync_ops SET status = 'applying', attempts = attempts + 1, received_at = NOW(3) WHERE op_id = ? AND status = 'failed'", [opId]);
        if (!claimed.affectedRows) return { op_id: opId, status: 'pending', error: 'Still being applied; send it again later' };
      } else {
        try {
          await db.query("INSERT INTO sys_sync_ops (op_id, device_id, user_id, kind, target, recorded_at, received_at, status) VALUES (?, ?, ?, ?, ?, ?, NOW(3), 'applying')",
            [opId, dev.id, req.user.id, String(op.kind || '').slice(0, 40), target.path ? (target.method + ' ' + target.path).slice(0, 160) : null,
              isNaN(new Date(op.recorded_at).getTime()) ? new Date() : new Date(op.recorded_at)]);
        } catch (e) {
          if (e.code === 'ER_DUP_ENTRY') return { op_id: opId, status: 'pending', error: 'Still being applied; send it again later' };
          throw e;
        }
      }
      var out;
      if (target.error) out = { status: 'rejected', http_status: 400, error: target.error, result: null };
      else {
        var r = await sync.replay(app, req, target, new Date(op.recorded_at));
        // 401: the sign-in ended before anything was done, so it is sent again later. No answer, or a server error: the work
        // may have been saved before the error, so sending it again could apply it twice; it is settled by a person ('unknown')
        var st = r.status >= 200 && r.status < 300 ? 'applied' : r.status === 401 ? 'failed' : r.status === 0 || r.status >= 500 ? 'unknown' : 'rejected';
        var why = String((r.body && r.body.error) || 'HTTP ' + r.status);
        if (st === 'unknown') why = 'The server had a problem (' + why + '); check in the office whether this was applied before sending it again';
        out = { status: st, http_status: r.status || null, error: st === 'applied' ? null : why.slice(0, 255),
          result: st === 'applied' ? r.body : null };
      }
      var text = out.result === null || out.result === undefined ? null : JSON.stringify(out.result);
      await db.query('UPDATE sys_sync_ops SET status = ?, http_status = ?, error = ?, result = ?, finished_at = NOW(3) WHERE op_id = ?',
        [out.status, out.http_status, out.error, text && text.length < 60000 ? text : null, opId]);
      return Object.assign({ op_id: opId }, out);
    }

    await db.query('UPDATE sys_sync_devices SET last_sync_at = NOW(), last_user_id = ? WHERE id = ?', [req.user.id, dev.id]);
    await db.query('DELETE FROM sys_sync_ops WHERE received_at < NOW() - INTERVAL ? DAY LIMIT 1000', [await settings.num('sync.keep_days', 180)]);
    var count = function (s) { return results.filter(function (x) { return x.status === s; }).length; };
    res.json({ results: results, applied: count('applied'), rejected: count('rejected'), failed: count('failed'), pending: count('pending'), unknown: count('unknown') });
  }));

  // ---------------------------------------------------------------- log
  router.get('/ops', auth.requireMenu('system'), h.wrap(async function (req, res) {
    var where = ['1 = 1'];
    var params = [];
    if (req.query.device_id) { where.push('o.device_id = ?'); params.push(req.query.device_id); }
    if (req.query.status) { where.push('o.status = ?'); params.push(req.query.status); }
    res.json(db.num(await db.query('SELECT o.op_id, o.device_id, d.name AS device_name, o.user_id, u.full_name AS user_name, o.kind, o.target, o.recorded_at, o.received_at, ' +
      'o.finished_at, o.status, o.http_status, o.attempts, o.error FROM sys_sync_ops o JOIN sys_sync_devices d ON d.id = o.device_id LEFT JOIN users u ON u.id = o.user_id ' +
      'WHERE ' + where.join(' AND ') + ' ORDER BY o.received_at DESC LIMIT ' + Math.min(1000, Number(req.query.limit) || 300), params), ['attempts']));
  }));

  return router;
};
