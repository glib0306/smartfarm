// Virtual demonstration data: the system and control side of the farm from 2026-09-01 to the demonstration "now".
//   acs_commands / acs_events   the automatic control history (hardware/acs.js): seed-dryer campaigns after the rice harvest,
//                               greenhouse programs (vents, heating, CO2), lighting / misting / booster schedules, operator
//                               commands with their refusals, an E-stop, a manual-override test and a communication drill
//   iot_comm_log                device communication history (hardware/devices.js): commissioning, sensor drop-outs,
//                               connection tests, restarts, the command time-outs of the flaky dryer PLC
//   cps_recommendations         closed decision-support history (cps/lib/advice.js): done, dismissed or expired, all decided
//                               well before "now", so the live engine raises its own open recommendations as before
//   cps_simulations             recorded simulations (scenario, plan, response) with the shapes the CPS screens read
//   ai_notes                    earlier notes of the local AI on the model screen (facts + checked notes)
//   sys_backups / sys_restores  backup history whose sets were removed (status deleted) and configuration restores
//   audit_log / am_login_history  every change above and the recorded farm work (orders, harvests, stock, finance,
//                               inspections, diaries) as requests of signed-in users, with sign-ins, failures and lockouts
// model_params is not generated here: it holds trained parameters only (core/models.js, checksums of migration 014,
// models_test.ts); 40-models.js stores the runs the application itself trained on this data.
'use strict';

module.exports = async function (ctx) {
  var NOW = ctx.NOW;
  var START = '2026-09-01';
  var q = ctx.q;
  var S = function (at, sec) { return ctx.fmtDT(new Date(ctx.parse(at).getTime() + Math.round(sec * 1000))); };
  var M = function (at, min) { return ctx.addMinutes(at, min); };
  var dow = function (d) { return ctx.parse(d).getUTCDay(); };
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function datesFrom(a, b) { var out = []; for (var d = a; d <= b; d = ctx.addDays(d, 1)) out.push(d); return out; }
  function r(v, n) { var f = Math.pow(10, n === undefined ? 1 : n); return Math.round(v * f) / f; }
  function fmtN(v) { return Math.round(v).toLocaleString('en-US'); }
  function before(at) { return at < NOW; }
  function hex(n) { var s = ''; for (var i = 0; i < n; i++) s += '0123456789abcdef'[ctx.int(0, 15)]; return s; }
  function byAt(a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; }

  // ================================================================ reference data (only rows with fixed dates)
  var users = await q('SELECT u.id, u.username, u.department_id, d.level FROM users u JOIN departments d ON d.id = u.department_id ORDER BY u.id');
  var U = {}; var UID = {};
  users.forEach(function (u) { U[u.username] = u.id; UID[u.id] = u; });
  var fields = (await q('SELECT f.id, f.soil_no, f.crop, f.cultivar_id, f.area_ha, f.grade, c.potential_yield FROM fields f JOIN cultivars c ON c.id = f.cultivar_id ORDER BY f.id'))
    .map(function (f) { f.area_ha = Number(f.area_ha); f.potential_yield = Number(f.potential_yield); return f; });
  var FB = {}; fields.forEach(function (f) { FB[f.id] = f; });
  var cultivars = await q('SELECT id, crop, name, seed_price, seed_recovery, potential_yield FROM cultivars ORDER BY id');
  var VALUE = {}; cultivars.forEach(function (c) { VALUE[c.id] = Number(c.seed_price) * Number(c.seed_recovery); });
  var PR = {}; (await q('SELECT item, value FROM prices')).forEach(function (p) { PR[p.item] = Number(p.value); });
  var harvests = await q("SELECT h.id, h.harvest_no, h.field_id, h.crop, DATE_FORMAT(h.harvest_date, '%Y-%m-%d') AS d, h.moisture_pct, h.net_kg, h.accepted_by, " +
    "DATE_FORMAT(h.accepted_at, '%Y-%m-%d %H:%i:%s') AS accepted_at FROM pm_harvests h ORDER BY h.harvest_date, h.id");
  var pests = await q('SELECT crop, name, category, optimum_temp, control_measure, pesticide, dose_per_ha, dose_unit FROM pest_catalog ORDER BY id');
  var controllers = await q('SELECT id, code, device_id, fail_safe FROM acs_controllers ORDER BY id');
  var points = await q('SELECT id, controller_id, tag, io, unit, min_value, max_value, safe_value, value, feedback, device_id, pump_id, interlock FROM acs_points ORDER BY id');
  var programs = await q('SELECT id, controller_id, code, name, input_tag, output_tag, setpoint, band, direction, on_value, off_value, enabled FROM acs_programs ORDER BY id');
  var schedules = await q('SELECT id, controller_id, name, point_tag FROM acs_schedules ORDER BY id');
  var devices = await q('SELECT id, device_no, category, interface, conn_config, poll_s, sensor_id, controller_id, simulated, status FROM iot_devices ORDER BY id');
  var DEV = {}; devices.forEach(function (d) { DEV[d.id] = d; });
  var devByNo = {}; devices.forEach(function (d) { devByNo[d.device_no] = d; });
  var plans = await q("SELECT id, plan_type, department_id, variant_name, DATE_FORMAT(period_start, '%Y-%m-%d') AS ps, DATE_FORMAT(period_end, '%Y-%m-%d') AS pe, status, " +
    "mech_ratio, expected_yield_t, expected_cost, expected_revenue FROM production_plans WHERE id >= 3 AND status = 'approved' AND plan_type IN ('monthly', 'fifteen') ORDER BY id");
  var nSettings = Number((await q('SELECT COUNT(*) AS n FROM sys_settings'))[0].n);
  var nRolePerm = Number((await q('SELECT COUNT(*) AS n FROM am_role_permissions'))[0].n);
  var nUserPerm = Number((await q('SELECT COUNT(*) AS n FROM user_permissions'))[0].n);

  // ================================================================ collectors
  var audit = [];       // { at, uid, method, path | pathFn, status, body, dur }
  var activity = [];    // { uid, at } every signed-in action (for the sign-in history)
  function act(uid, at, method, path, status, body, dur) {
    var row = { at: at, uid: uid, method: method, path: typeof path === 'function' ? null : path, pathFn: typeof path === 'function' ? path : null,
      status: status || 200, body: body === undefined ? null : body, dur: dur === undefined ? ctx.int(9, 160) : dur };
    audit.push(row);
    if (uid) activity.push({ uid: uid, at: at });
    return row;
  }

  // ================================================================ automatic control history (hardware/acs.js)
  var C = {}; controllers.forEach(function (c) { C[c.id] = { id: c.id, code: c.code, device_id: c.device_id, fail_safe: c.fail_safe, mode: c.id === 4 ? 'manual' : 'auto',
    estop: false, estop_at: null, override: false, comm: 'online', profile: 'normal' }; });
  var P = {}; var PID = {};
  points.forEach(function (p) {
    var o = { id: p.id, cid: p.controller_id, tag: p.tag, io: p.io, unit: p.unit, min: p.min_value === null ? null : Number(p.min_value),
      max: p.max_value === null ? null : Number(p.max_value), safe: p.safe_value === null ? null : Number(p.safe_value),
      value: p.value === null ? null : Number(p.value), device_id: p.device_id, pump_id: p.pump_id, interlock: p.interlock };
    o.feedback = o.value;
    (P[p.controller_id] = P[p.controller_id] || {})[p.tag] = o; PID[p.id] = o;
  });
  var PROG = {}; programs.forEach(function (g) { PROG[g.code] = g; g.last = null; });
  var SCH = {}; schedules.forEach(function (s) { SCH[s.name] = s; });
  var cmds = [];
  var events = [];
  var comm = [];
  var tx4 = 0; // transmissions to the flaky dryer PLC: every third gets no answer
  var opLog = []; // operator commands for the audit trail

  function unitTxt(p) { return p.unit ? ' ' + p.unit : ''; }
  function ev(cid, pid, at, cat, sev, msg, uid) {
    var e = { controller_id: cid, point_id: pid || null, at: at, category: cat, severity: sev, message: String(msg).slice(0, 255), user_id: uid || null, ack_by: null, ack_at: null };
    events.push(e);
    return e;
  }
  function devLog(deviceId, at, event, detail, latency, uid) {
    var x = { device_id: deviceId, at: at, event: event, detail: detail, latency_ms: latency === undefined ? null : latency, user_id: uid || null };
    comm.push(x);
    return x;
  }
  function normalise(p, action, value) {
    var a = String(action || 'set').toLowerCase();
    if (p.io === 'DO') {
      if (['start', 'open', 'on'].indexOf(a) >= 0) return 1;
      if (['stop', 'close', 'off'].indexOf(a) >= 0) return 0;
      if (value !== 0 && value !== 1) throw { msg: p.tag + ' is a digital output: 0 (off) or 1 (on)', kind: 'validation' };
      return value;
    }
    if (a === 'open') return p.max;
    if (a === 'close') return p.min;
    if ((p.min !== null && value < p.min) || (p.max !== null && value > p.max)) throw { msg: p.tag + ' accepts ' + p.min + ' .. ' + p.max + unitTxt(p) + ', not ' + value, kind: 'validation' };
    return value;
  }
  // the checks of acs.check() that matter for this history; o.res = reservoir level for reservoir_min
  function check(c, p, value, o) {
    if (o.source === 'estop' || o.source === 'failsafe') return;
    if (c.comm !== 'online') throw { msg: c.code + ' is not reachable (communication ' + c.comm + ')', kind: 'communication' };
    if (c.estop) throw { msg: c.code + ' is in emergency stop since ' + c.estop_at + ': reset it first', kind: 'estop' };
    if (c.override) throw { msg: c.code + ' is under manual override at the panel', kind: 'override' };
    if (p.override) throw { msg: p.tag + ' is under manual override (local hand switch)', kind: 'override' };
    if (o.source === 'operator' && c.mode === 'auto') {
      var prog = programs.filter(function (g) { return g.controller_id === c.id && g.output_tag === p.tag && Number(g.enabled) === 1 && g.direction !== 'guard'; })[0];
      if (prog) throw { msg: p.tag + ' is driven by program ' + prog.code + ' (' + prog.name + ') in automatic mode: switch ' + c.code + ' to manual or disable the program', kind: 'mode' };
    }
    if (p.device_id) {
      var d = DEV[p.device_id];
      if (d && d.status !== 'active' && value > (p.safe || 0)) throw { msg: d.device_no + ' is in ' + d.status + ': it cannot be started', kind: 'interlock' };
    }
    if (!p.interlock || !(value > 0)) return;
    var il = p.interlock.split(':');
    if (il[0] === 'reservoir_min') {
      if (o.res !== undefined && o.res < 1) throw { msg: 'Reservoir level ' + o.res + ' m is below 1 m: ' + p.tag + ' would run dry', kind: 'interlock' };
    } else if (il[0] === 'requires') {
      var req = P[c.id][il[1]];
      if (!req || !(req.value > 0)) throw { msg: p.tag + ' needs ' + il[1] + ' running first', kind: 'interlock' };
    } else if (il[0] === 'not_with') {
      var other = P[c.id][il[1]];
      var lim = Number(il[2] || 0);
      if (other && other.value > lim) throw { msg: p.tag + ' is blocked while ' + il[1] + ' is above ' + lim + unitTxt(other), kind: 'interlock' };
    }
  }

  /** one command through the pipeline at time `at`; returns the acs_commands row (with .end = time it finished) */
  function command(cid, tag, at, o) {
    var c = C[cid];
    var p = P[cid][tag];
    var source = o.source || 'operator';
    var row = { controller_id: cid, point_id: p.id, action: String(o.action || 'set').slice(0, 10), value: null, prev_value: p.value, source: source,
      requested_by: o.uid || null, reason: o.reason || null, ref: o.ref || null, status: null, reject_reason: null, requested_at: at, sent_at: null,
      confirmed_at: null, feedback: null, latency_ms: null, error: null, end: at, tag: tag };
    var value;
    function reject(e) {
      row.status = 'rejected';
      row.reject_reason = e.msg;
      row.value = value === undefined ? (typeof o.value === 'number' ? o.value : null) : value;
      row.refusal = e.kind;
      row.end = S(at, 0);
      cmds.push(row);
      if (e.kind === 'interlock' && source === 'operator') ev(cid, p.id, at, 'interlock', 'warning', 'Command refused by interlock: ' + e.msg, o.uid);
      return row;
    }
    try {
      value = normalise(p, o.action, o.value);
      if (source !== 'estop' && source !== 'failsafe' && value === p.value && p.feedback === p.value) throw { msg: p.tag + ' is already at ' + value + unitTxt(p), kind: 'no_change' };
      check(c, p, value, o);
    } catch (e) { return reject(e); }
    // stopping an output first stops the outputs that depend on it
    var t = at;
    var deps = Object.keys(P[cid]).map(function (k) { return P[cid][k]; }).filter(function (d) {
      if (d.id === p.id || !d.interlock || !(d.value > 0)) return false;
      var il = d.interlock.split(':');
      return (il[0] === 'requires' && il[1] === p.tag && !(value > 0)) || (il[0] === 'not_with' && il[1] === p.tag && value > Number(il[2] || 0));
    });
    var notStopped = [];
    deps.forEach(function (d) {
      var dr = command(cid, d.tag, t, { action: 'set', value: d.io === 'DO' ? 0 : d.safe, source: source === 'estop' ? 'estop' : 'interlock', uid: o.uid,
        reason: 'interlock: ' + p.tag + ' -> ' + value });
      t = dr.end;
      if (dr.status !== 'confirmed' && !(dr.status === 'rejected' && dr.refusal === 'no_change')) notStopped.push(d.tag + ' (' + dr.status + ')');
    });
    if (notStopped.length && source !== 'estop' && source !== 'failsafe') {
      row.requested_at = t;
      return reject({ msg: p.tag + ' -> ' + value + ' refused: the dependent output ' + notStopped.join(', ') + ' did not confirm its stop', kind: 'interlock' });
    }
    row.requested_at = t; row.sent_at = t; row.value = value;
    var timeout = false;
    if (c.profile === 'flaky') { tx4++; timeout = tx4 % 3 === 0; }
    if (timeout) {
      row.status = 'timeout'; row.latency_ms = 5000 + ctx.int(2, 14); row.error = 'no feedback within 5 s';
      row.end = S(t, 5);
      cmds.push(row);
      ev(cid, p.id, row.end, 'command_failed', 'serious', c.code + ' ' + p.tag + ': no feedback within 5 s', o.uid);
      if (c.device_id) {
        var lg = devLog(c.device_id, row.end, 'timeout', null);
        lg.detailFn = function () { return 'command ' + row.cmd_no + ' ' + p.tag + ': no feedback within 5 s'; };
      }
      return row;
    }
    var lat = 120 + (p.id * 37) % 180 + ctx.int(3, 26);
    row.status = 'confirmed'; row.latency_ms = lat; row.feedback = value; row.confirmed_at = S(t, lat / 1000); row.end = row.confirmed_at;
    p.value = value; p.feedback = value;
    cmds.push(row);
    return row;
  }

  /** an operator command with its audit row (POST /api/hw/acs/command) */
  function op(cid, tag, at, action, value, reason, ref, uid) {
    uid = uid || U.acs_operator;
    var body = { controller_id: cid, tag: tag, action: action };
    if (value !== undefined && value !== null) body.value = value;
    if (reason) body.reason = reason;
    if (ref) body.ref = ref;
    var row = command(cid, tag, at, { action: action, value: value, source: 'operator', uid: uid, reason: reason, ref: ref, res: op.res });
    var status = row.status === 'confirmed' ? 200 : row.status === 'rejected' ? 409 : 504;
    act(uid, S(row.end, 0), 'POST', '/api/hw/acs/command', status, body, row.status === 'rejected' ? ctx.int(9, 40) : row.latency_ms + ctx.int(8, 30));
    return row;
  }
  /** the operator repeats a command that got no answer, a minute or two later */
  function opSure(cid, tag, at, action, value, reason, ref) {
    var row = op(cid, tag, at, action, value, reason, ref);
    for (var i = 0; i < 2 && (row.status === 'timeout' || row.status === 'failed'); i++) row = op(cid, tag, M(row.end, ctx.num(0.6, 2.2)), action, value, reason, ref);
    return row;
  }
  function running(cid) { var c = C[cid]; return c.mode === 'auto' && !c.estop && !c.override && c.comm === 'online'; }
  function program(code, at, x) {
    var g = PROG[code];
    if (!running(g.controller_id)) return null; // the control loop runs programs only in automatic mode, without E-stop or override
    var outP = P[g.controller_id][g.output_tag];
    var sp = Number(g.setpoint), band = Number(g.band), on = Number(g.on_value), off = Number(g.off_value);
    var want = null;
    if (g.direction === 'cool') want = x > sp + band ? on : x < sp - band ? off : null;
    else if (g.direction === 'heat') want = x < sp - band ? on : x > sp + band ? off : null;
    else if (g.direction === 'guard') want = x < sp && outP.value !== off ? off : null;
    if (want === null || want === outP.value) return null;
    var row = command(g.controller_id, g.output_tag, at, { action: 'set', value: want, source: 'program', reason: g.code + ': ' + g.input_tag + ' ' + x + ' against ' + sp + ' ± ' + band });
    var action = row.status === 'rejected' ? 'held: ' + row.reject_reason : (row.status === 'confirmed' ? 'set ' : row.status + ' ') + g.output_tag + ' = ' + want + ' (' + g.input_tag + ' ' + x + ')';
    if (row.status === 'rejected' && g.last !== action) ev(g.controller_id, outP.id, row.end, 'program', 'warning', g.code + ' ' + action);
    g.last = action;
    return row;
  }
  function schedule(name, at, value, end) {
    var s = SCH[name];
    if (!running(s.controller_id)) return null;
    var p = P[s.controller_id][s.point_tag];
    if (end && s.refused) { s.refused = false; return null; } // a refused start is not a running window: no end command
    var row = command(s.controller_id, s.point_tag, at, { action: 'set', value: end ? (p.safe === null ? 0 : p.safe) : value, source: 'schedule',
      reason: (end ? 'schedule end: ' : 'schedule: ') + name });
    if (!end) s.refused = row.status === 'rejected';
    return row;
  }

  var intents = []; // { at, fn } run in time order, so every command sees the outputs as they were then
  function at(at0, fn) { if (before(at0)) intents.push({ at: at0, fn: fn, n: intents.length }); }

  // ---------------------------------------------------------------- seed dryer campaigns (ACS-04, manual mode, operator)
  var dryDays = {};
  var dryStopped = {};
  harvests.filter(function (h) { return h.crop === 'rice' && Number(h.moisture_pct) >= 21; }).forEach(function (h) {
    var d = ctx.addDays(h.d, 1);
    if (!dryDays[d]) dryDays[d] = h;
  });
  var dryList = Object.keys(dryDays).sort();
  dryList.forEach(function (d, i) {
    var h = dryDays[d];
    var f = FB[h.field_id];
    var reason = 'Drying seed lot ' + h.harvest_no + ' (' + f.soil_no + ', ' + Number(h.moisture_pct) + ' % moisture)';
    var setT = Number(h.moisture_pct) >= 22.5 ? 42 : Number(h.moisture_pct) >= 21 ? 40 : 38;
    var t0 = ctx.at(d, 7, 8);
    at(t0, function () {
      var t = t0;
      if (i === 2) { // burner before the fan: refused by the interlock
        var rj = op(4, 'BURNER', t, 'on', null, reason, h.harvest_no);
        t = M(rj.end, ctx.num(0.3, 1.2));
      }
      var a = opSure(4, 'FAN_RUN', t, 'on', null, reason, h.harvest_no); t = M(a.end, ctx.num(0.4, 1.5));
      if (i === 4) { var bad = op(4, 'AIR_SET', t, 'set', 50, 'faster drying for ' + h.harvest_no, h.harvest_no); t = M(bad.end, ctx.num(0.3, 1)); setT = 45; }
      if (P[4].AIR_SET.value !== setT) { a = opSure(4, 'AIR_SET', t, 'set', setT, reason, h.harvest_no); t = M(a.end, ctx.num(0.3, 1.2)); }
      a = opSure(4, 'BURNER', t, 'on', null, reason, h.harvest_no); t = M(a.end, ctx.num(2, 6));
      a = opSure(4, 'CONVEYOR', t, 'on', null, reason, h.harvest_no); t = M(a.end, ctx.num(0.5, 2));
      if (i === 6) op(4, 'CONVEYOR', M(t, ctx.num(20, 40)), 'on', null, 'conveyor check', h.harvest_no); // already running
    });
    if (i % 3 === 1) {
      var tm = ctx.at(d, 11, 13);
      at(tm, function () { if (P[4].BURNER.value > 0) opSure(4, 'AIR_SET', tm, 'set', setT === 38 ? 40 : 38, 'grain moisture ' + ctx.num(15.5, 17.8, 1) + ' %: air temperature adjusted', h.harvest_no); });
    }
    var te = ctx.at(d, 16, 17);
    at(te, function () {
      if (C[4].estop || dryStopped[d]) return;
      var t = te;
      var a = opSure(4, 'CONVEYOR', t, 'off', null, 'lot ' + h.harvest_no + ' dried to ' + ctx.num(12.6, 13.8, 1) + ' %', h.harvest_no); t = M(a.end, ctx.num(0.5, 2));
      a = opSure(4, 'BURNER', t, 'off', null, 'drying finished', h.harvest_no); t = M(a.end, ctx.num(18, 35));
      opSure(4, 'FAN_RUN', t, 'off', null, 'cooling finished', h.harvest_no);
    });
  });
  // the radio link to the dryer PLC degraded: the simulator shows it as the flaky profile from then on
  at('2026-10-01 10:12:33', function () {
    C[4].profile = 'flaky';
    ev(4, null, '2026-10-01 10:12:33', 'program', 'info', 'ACS-04 simulator profile set to flaky', U.admin);
    act(U.admin, '2026-10-01 10:12:33', 'POST', '/api/hw/acs/controllers/4/profile', 200, { profile: 'flaky' });
  });
  // manual override test at the dryer panel (simulated hand switch), and the E-stop of the burner
  if (dryList.length > 8) {
    var dOv = dryList[5];
    var tOv = ctx.at(dOv, 10, 11);
    at(tOv, function () {
      C[4].override = true;
      ev(4, null, tOv, 'override', 'warning', 'ACS-04 panel manual override ON (simulated hand switch)', U.admin);
      act(U.admin, tOv, 'POST', '/api/hw/acs/controllers/4/override', 200, { on: true });
      op(4, 'CONVEYOR', M(tOv, ctx.num(2, 5)), 'off', null, 'conveyor jam at the elevator');
      var tOff = M(tOv, ctx.num(14, 25));
      C[4].override = false;
      ev(4, null, tOff, 'override', 'warning', 'ACS-04 panel manual override off (simulated hand switch)', U.admin);
      act(U.admin, tOff, 'POST', '/api/hw/acs/controllers/4/override', 200, { on: false });
    });
    var dEs = dryList[8];
    var tEs = ctx.at(dEs, 14, 15);
    at(tEs, function () {
      var reason = 'Burner flame-failure alarm at the dryer';
      var c = C[4];
      c.estop = true; c.estop_at = tEs;
      ev(4, null, tEs, 'estop', 'critical', 'EMERGENCY STOP ACS-04: ' + reason, U.acs_operator);
      var t = S(tEs, 1);
      ['FAN_RUN', 'BURNER', 'CONVEYOR', 'AIR_SET'].forEach(function (tag) {
        var p = P[4][tag];
        if (p.safe === null || p.value === p.safe) return;
        var rr = command(4, tag, t, { action: 'set', value: p.safe, source: 'estop', uid: U.acs_operator, reason: reason });
        t = rr.end;
      });
      act(U.acs_operator, t, 'POST', '/api/hw/acs/estop', 200, { controller_id: 4, reason: reason }, ctx.int(400, 900));
      op(4, 'CONVEYOR', M(t, ctx.num(3, 6)), 'on', null, 'restart conveyor');
      var tr = M(tEs, ctx.int(38, 55));
      var why = 'flame sensor cleaned and burner checked by the technician';
      c.estop = false;
      ev(4, null, tr, 'reset', 'warning', 'E-stop reset on ACS-04: ' + why + ' (outputs stay in their safe state until commanded)', U.admin);
      act(U.admin, tr, 'POST', '/api/hw/acs/controllers/4/reset', 200, { reason: why });
      var t2 = M(tr, ctx.num(5, 12));
      ['BURNER', 'CONVEYOR'].forEach(function (tag) { if (P[4][tag].value > 0) { var x = opSure(4, tag, t2, 'off', null, 'after E-stop reset'); t2 = M(x.end, 1); } });
      if (P[4].AIR_SET.value !== 38) { var y = opSure(4, 'AIR_SET', t2, 'set', 38, 'after E-stop reset'); t2 = M(y.end, 1); }
      if (P[4].FAN_RUN.value > 0) opSure(4, 'FAN_RUN', M(t2, ctx.num(15, 25)), 'off', null, 'dryer cooled down after the E-stop');
      dryStopped[dEs] = true;
    });
  }

  // ---------------------------------------------------------------- greenhouses (ACS-01, ACS-02, automatic mode)
  var drill = '2026-11-18';
  var service = '2026-10-21';
  datesFrom('2026-09-10', NOW.slice(0, 10)).forEach(function (d) {
    var m = d.slice(5, 7);
    // roof vents on warm, sunny days
    if (d <= '2026-10-20') {
      [['GHA-VENT', 1, 27.6, 29.6, 22.6, 24.4], ['GHB-VENT', 2, 26.6, 28.4, 21.8, 23.4]].forEach(function (v) {
        if (!ctx.chance(m === '09' ? 0.3 : 0.15) || (v[1] === 1 && d === service)) return;
        var t1 = ctx.at(d, 11, 13), t2 = ctx.at(d, 15, 17);
        at(t1, function () { program(v[0], t1, ctx.num(v[2], v[3], 2)); });
        at(t2, function () { program(v[0], t2, ctx.num(v[4], v[5], 2)); });
      });
    }
    // night heating
    if (d >= '2026-10-25' && d < NOW.slice(0, 10)) {
      [['GHA-HEAT', 1, 14.1, 14.95, 17.1, 18.6, d >= '2026-11-10' ? 0.38 : 0.22], ['GHB-HEAT', 2, 12.1, 12.95, 15.1, 16.5, d >= '2026-11-10' ? 0.3 : 0.15]].forEach(function (v) {
        if (!ctx.chance(v[6])) return;
        var t1 = ctx.at(d, 18, 23), t2 = ctx.at(ctx.addDays(d, 1), 8, 10);
        at(t1, function () { program(v[0], t1, ctx.num(v[2], v[3], 2)); });
        at(t2, function () { program(v[0], t2, ctx.num(v[4], v[5], 2)); });
      });
    }
    // CO2 enrichment in GH-A in the morning under the lamps
    if (d >= '2026-11-30' && ctx.chance(0.35)) {
      var c1 = ctx.at(d, 5, 6), c2 = ctx.at(d, 7, 9);
      at(c1, function () { program('GHA-CO2', c1, ctx.num(478, 515, 0)); });
      at(c2, function () { program('GHA-CO2', c2, ctx.num(686, 760, 0)); });
    }
    // schedules
    if (d >= '2026-11-30') {
      var l1 = d + ' 05:00:' + ctx.pad(ctx.int(1, 15)), l2 = d + ' 07:00:' + ctx.pad(ctx.int(1, 15));
      at(l1, function () { schedule('GH-A morning lighting', l1, 1); });
      at(l2, function () { schedule('GH-A morning lighting', l2, 0, true); });
    }
    if (d >= '2026-12-05') {
      var b1 = d + ' 05:30:' + ctx.pad(ctx.int(1, 15)), b2 = d + ' 07:00:' + ctx.pad(ctx.int(16, 30));
      at(b1, function () { schedule('GH-B morning lighting', b1, 1); });
      at(b2, function () { schedule('GH-B morning lighting', b2, 0, true); });
      var m1 = d + ' 12:30:' + ctx.pad(ctx.int(1, 15)), m2 = d + ' 12:40:' + ctx.pad(ctx.int(1, 15));
      at(m1, function () { schedule('GH-A midday misting', m1, 1); });
      at(m2, function () { schedule('GH-A midday misting', m2, 0, true); });
    }
    if (d >= '2026-10-14' && d <= '2026-11-27' && [1, 3, 5].indexOf(dow(d)) >= 0) {
      var s1 = d + ' 06:00:' + ctx.pad(ctx.int(1, 15)), s2 = d + ' 07:30:' + ctx.pad(ctx.int(1, 15));
      at(s1, function () { schedule('Wheat strips booster B1', s1, 1); });
      at(s2, function () { schedule('Wheat strips booster B1', s2, 0, true); });
    }
  });
  // CO2 dosing refused while the vents are open (program held)
  at('2026-09-16 11:21:40', function () { program('GHA-VENT', '2026-09-16 11:21:40', 28.34); });
  at('2026-09-16 12:58:05', function () { program('GHA-CO2', '2026-09-16 12:58:05', 497); });
  at('2026-09-16 15:42:17', function () { program('GHA-VENT', '2026-09-16 15:42:17', 23.12); });
  // operator on a program-driven output in automatic mode: refused
  at('2026-09-24 10:41:13', function () { op(2, 'VENT', '2026-09-24 10:41:13', 'set', 50, 'more air for the seedlings'); });
  // vent motor service on GH-A: manual mode, operator tests, back to automatic
  at(service + ' 09:04:31', function () {
    var t = service + ' 09:04:31';
    var why = 'vent motor VNT-A gearbox service';
    C[1].mode = 'manual';
    ev(1, null, t, 'mode', 'info', 'ACS-01 switched to manual mode: ' + why, U.admin);
    act(U.admin, t, 'POST', '/api/hw/acs/controllers/1/mode', 200, { mode: 'manual', reason: why });
    var x = op(1, 'VENT', M(t, 6), 'close', null, 'vent motor test: closed position'); t = x.end;
    x = op(1, 'VENT', M(t, 4), 'open', null, 'vent motor test: full stroke'); t = x.end;
    x = op(1, 'CO2_DOSE', M(t, 2), 'on', null, 'dosing valve test'); t = x.end;
    x = op(1, 'VENT', M(t, 5), 'set', 20, 'vent motor test finished'); t = x.end;
    x = op(1, 'CO2_DOSE', M(t, 2), 'on', null, 'dosing valve test'); t = x.end;
    x = op(1, 'CO2_DOSE', M(t, 3), 'off', null, 'dosing valve test finished'); t = x.end;
    var t2 = M(t, ctx.int(20, 40));
    C[1].mode = 'auto';
    ev(1, null, t2, 'mode', 'info', 'ACS-01 switched to auto mode: gearbox serviced, vent travel checked', U.admin);
    act(U.admin, t2, 'POST', '/api/hw/acs/controllers/1/mode', 200, { mode: 'auto', reason: 'gearbox serviced, vent travel checked' });
  });
  // pump station: sluice gate settings, the booster in maintenance, pump P2 bearing check, dry-running protection
  ['2026-09-11', '2026-09-18', '2026-10-05', '2026-10-15', '2026-10-26', '2026-11-06', '2026-11-16'].forEach(function (d, i) {
    var t1 = ctx.at(d, 7, 9), t2 = ctx.at(d, 15, 17);
    var fs = ['F-25', 'F-28', 'F-31', 'F-34', 'F-37', 'F-40', 'F-43'][i];
    at(t1, function () { op(3, 'SL02_POS', t1, 'set', 80, 'East canal: irrigation of the wheat strips from ' + fs); });
    at(t2, function () { op(3, 'SL02_POS', t2, 'set', 45, 'East canal back to the base flow'); });
  });
  at('2026-10-16 08:12:40', function () { op(3, 'B2_RUN', '2026-10-16 08:12:40', 'on', null, 'south-west fields need water'); });
  at('2026-11-04 09:20:05', function () {
    var a = op(3, 'P2_RUN', '2026-11-04 09:20:05', 'off', null, 'Pump P2 bearing check (work order)');
    op(3, 'P2_RUN', M(a.end, ctx.int(95, 130)), 'on', null, 'bearing checked, P2 back in service');
  });
  at('2026-10-30 06:41:22', function () {
    program('RES-GUARD', '2026-10-30 06:41:22', 0.93);
    op.res = 0.97;
    op(3, 'P1_RUN', '2026-10-30 08:34:10', 'on', null, 'reservoir refilling, restart intake');
    op.res = 1.12;
    op(3, 'P1_RUN', '2026-10-30 11:47:52', 'on', null, 'reservoir above the minimum again');
    op.res = undefined;
  });
  // CO2 enrichment asked for while the vents were open: held by the not_with interlock
  ['2026-09-22', '2026-09-29', '2026-10-07', '2026-10-14'].forEach(function (d) {
    var t1 = ctx.at(d, 10, 11), t2 = M(t1, ctx.int(40, 80)), t3 = ctx.at(d, 15, 16);
    at(t1, function () { program('GHA-VENT', t1, ctx.num(27.7, 28.9, 2)); });
    at(t2, function () { program('GHA-CO2', t2, ctx.num(470, 515, 0)); });
    at(t3, function () { program('GHA-VENT', t3, ctx.num(22.8, 24.3, 2)); });
  });
  // the booster in maintenance asked for again, and a burner started before its fan
  ['2026-10-23 07:48:12', '2026-11-09 06:52:40'].forEach(function (t) { at(t, function () { op(3, 'B2_RUN', t, 'on', null, 'south-west strips: B1 alone is not enough'); }); });
  // GH-B dehumidifying program off for two days (fans run all the time for the seedlings)
  [['2026-11-05 08:31:10', false], ['2026-11-07 16:05:44', true]].forEach(function (x) {
    at(x[0], function () {
      var g = PROG['GHB-RH'];
      g.enabled = x[1] ? 1 : 0;
      ev(2, null, x[0], 'program', 'info', g.code + ' ' + (x[1] ? 'enabled' : 'disabled'), U.admin);
      act(U.admin, x[0], 'POST', '/api/hw/acs/programs/' + g.id + '/enable', 200, { enabled: x[1] });
    });
  });
  // pump station: leak on the station floor, emergency stop, repair, restart by hand in manual mode
  at('2026-11-24 13:16:52', function () {
    var t = '2026-11-24 13:16:52';
    var reason = 'water on the pump station floor: leaking flange at P1';
    var c = C[3];
    c.estop = true; c.estop_at = t;
    ev(3, null, t, 'estop', 'critical', 'EMERGENCY STOP ACS-03: ' + reason, U.acs_operator);
    var tt = S(t, 1);
    ['P1_RUN', 'P2_RUN', 'B1_RUN', 'B2_RUN', 'SL01_POS', 'SL02_POS'].forEach(function (tag) {
      var p = P[3][tag];
      if (p.safe === null || p.value === p.safe) return;
      tt = command(3, tag, tt, { action: 'set', value: p.safe, source: 'estop', uid: U.acs_operator, reason: reason }).end;
    });
    act(U.acs_operator, tt, 'POST', '/api/hw/acs/estop', 200, { controller_id: 3, reason: reason }, ctx.int(600, 1200));
    op(3, 'P2_RUN', M(tt, ctx.num(8, 15)), 'on', null, 'east fields still need water');
    var tr = M(t, ctx.int(150, 190));
    var why = 'flange gasket replaced, floor dry, pumps checked';
    c.estop = false;
    ev(3, null, tr, 'reset', 'warning', 'E-stop reset on ACS-03: ' + why + ' (outputs stay in their safe state until commanded)', U.admin);
    act(U.admin, tr, 'POST', '/api/hw/acs/controllers/3/reset', 200, { reason: why });
    var tm = M(tr, ctx.int(3, 8));
    c.mode = 'manual';
    ev(3, null, tm, 'mode', 'info', 'ACS-03 switched to manual mode: restart after the repair', U.admin);
    act(U.admin, tm, 'POST', '/api/hw/acs/controllers/3/mode', 200, { mode: 'manual', reason: 'restart after the repair' });
    op.res = 1.46;
    var x = opSure(3, 'P1_RUN', M(tm, 2), 'on', null, 'restart after the repair'); var t2 = M(x.end, 3);
    x = opSure(3, 'P2_RUN', t2, 'on', null, 'restart after the repair'); t2 = M(x.end, 2);
    x = opSure(3, 'SL01_POS', t2, 'set', 60, 'reservoir outlet back to its setting'); t2 = M(x.end, 2);
    x = opSure(3, 'SL02_POS', t2, 'set', 45, 'east canal back to the base flow'); t2 = M(x.end, 4);
    op.res = undefined;
    c.mode = 'auto';
    ev(3, null, t2, 'mode', 'info', 'ACS-03 switched to auto mode: station running again', U.admin);
    act(U.admin, t2, 'POST', '/api/hw/acs/controllers/3/mode', 200, { mode: 'auto', reason: 'station running again' });
  });
  // misting pump hand switch on GH-A (simulated): the schedule's start is refused while it is on
  at('2026-12-09 12:21:05', function () {
    var t = '2026-12-09 12:21:05';
    var p = P[1].MIST;
    p.override = true;
    ev(1, p.id, t, 'override', 'warning', 'MIST manual override ON (simulated hand switch)', U.admin);
    act(U.admin, t, 'POST', '/api/hw/acs/controllers/1/override', 200, { point_id: p.id, on: true });
  });
  at('2026-12-09 12:51:47', function () {
    var p = P[1].MIST;
    p.override = false;
    ev(1, p.id, '2026-12-09 12:51:47', 'override', 'warning', 'MIST manual override off (simulated hand switch)', U.admin);
    act(U.admin, '2026-12-09 12:51:47', 'POST', '/api/hw/acs/controllers/1/override', 200, { point_id: p.id, on: false });
  });
  // re-drying of stored wheat seed lots that took up moisture
  [['2026-11-10', 'WS-L07'], ['2026-11-19', 'WS-L11']].forEach(function (x) {
    var t0 = ctx.at(x[0], 8, 9), te = ctx.at(x[0], 14, 15);
    var reason = 'Re-drying stored wheat seed lot ' + x[1] + ' (14.6 % moisture)';
    at(t0, function () {
      var a = opSure(4, 'FAN_RUN', t0, 'on', null, reason); var t = M(a.end, 1);
      a = opSure(4, 'AIR_SET', t, 'set', 36 > 30 ? 36 : 30, reason); t = M(a.end, 1);
      a = opSure(4, 'BURNER', t, 'on', null, reason); t = M(a.end, 3);
      opSure(4, 'CONVEYOR', t, 'on', null, reason);
    });
    at(te, function () {
      var a = opSure(4, 'CONVEYOR', te, 'off', null, 'lot ' + x[1] + ' at 12.' + ctx.int(4, 9) + ' %'); var t = M(a.end, 1);
      a = opSure(4, 'BURNER', t, 'off', null, 'drying finished'); t = M(a.end, ctx.num(18, 30));
      a = opSure(4, 'FAN_RUN', t, 'off', null, 'cooling finished'); t = M(a.end, 1);
      opSure(4, 'AIR_SET', t, 'set', 38, 'back to the rice setting');
    });
  });
  // communication drill on GH-B: simulator profile offline, fail-safe, restored, fans back on by hand
  at(drill + ' 10:02:14', function () {
    var t = drill + ' 10:02:14';
    var c = C[2];
    ev(2, null, t, 'program', 'info', 'ACS-02 simulator profile set to offline', U.admin);
    act(U.admin, t, 'POST', '/api/hw/acs/controllers/2/profile', 200, { profile: 'offline' });
    var tOff = S(t, ctx.int(72, 86));
    c.comm = 'offline';
    ev(2, null, tOff, 'comm_failure', 'serious', 'ACS-02 lost communication with the server; it applies its own fail-safe: ' + c.fail_safe);
    var outs = Object.keys(P[2]).map(function (k) { return P[2][k]; }).filter(function (p) { return (p.io === 'DO' || p.io === 'AO') && p.safe !== null && p.value !== p.safe; });
    outs.forEach(function (p) { p.value = p.safe; p.feedback = p.safe; });
    if (outs.length) ev(2, null, tOff, 'failsafe', 'warning', 'ACS-02 fail-safe: ' + outs.map(function (p) { return p.tag + '=' + p.safe; }).join(', '));
    devLog(c.device_id, tOff, 'offline', 'ACS controller lost communication');
    var tw = S(tOff, ctx.int(20, 55));
    devices.filter(function (d) { return d.controller_id === 2; }).forEach(function (d) { devLog(d.id, tw, 'offline', 'state online -> offline'); });
    op(2, 'FAN', M(tOff, 3), 'on', null, 'check: controller unreachable');
    var tBack = M(t, ctx.int(11, 14));
    ev(2, null, tBack, 'program', 'info', 'ACS-02 simulator profile set to normal', U.admin);
    act(U.admin, tBack, 'POST', '/api/hw/acs/controllers/2/profile', 200, { profile: 'normal' });
    var tOn = S(tBack, ctx.int(14, 16));
    c.comm = 'online';
    ev(2, null, tOn, 'comm_failure', 'info', 'ACS-02 communication restored');
    var tw2 = S(tOn, ctx.int(20, 55));
    devices.filter(function (d) { return d.controller_id === 2; }).forEach(function (d) { devLog(d.id, tw2, 'online', 'state offline -> online'); });
    program('GHB-VENT', S(tOn, 31), 19.4);
    var tm = M(tOn, ctx.int(4, 7));
    c.mode = 'manual';
    ev(2, null, tm, 'mode', 'info', 'ACS-02 switched to manual mode: fans back on after the communication drill', U.admin);
    act(U.admin, tm, 'POST', '/api/hw/acs/controllers/2/mode', 200, { mode: 'manual', reason: 'fans back on after the communication drill' });
    var f = op(2, 'FAN', M(tm, 1.5), 'on', null, 'circulation after the fail-safe');
    var ta = M(f.end, 2);
    c.mode = 'auto';
    ev(2, null, ta, 'mode', 'info', 'ACS-02 switched to auto mode: drill finished', U.admin);
    act(U.admin, ta, 'POST', '/api/hw/acs/controllers/2/mode', 200, { mode: 'auto', reason: 'drill finished' });
  });

  intents.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : a.n - b.n; });
  intents.forEach(function (x) { x.fn(); });

  // command numbers per day in time order, then the acknowledgements of the events that needed someone
  cmds.sort(function (a, b) { return a.requested_at < b.requested_at ? -1 : a.requested_at > b.requested_at ? 1 : 0; });
  var perDay = {};
  cmds.forEach(function (c) {
    var day = c.requested_at.slice(0, 10).replace(/-/g, '');
    perDay[day] = (perDay[day] || 0) + 1;
    c.cmd_no = 'CMD-' + day + '-' + String(perDay[day]).padStart(5, '0');
  });
  events.sort(byAt);
  var evBase = Number((await q('SELECT COALESCE(MAX(id), 0) AS m FROM acs_events'))[0].m);
  events.forEach(function (e, i) {
    e.id = evBase + i + 1;
    if (e.severity === 'info') return;
    var who = e.category === 'estop' || e.category === 'comm_failure' || e.category === 'failsafe' || e.category === 'reset' || e.category === 'override' ? U.admin : U.acs_operator;
    var ackAt = M(e.at, e.category === 'command_failed' ? ctx.num(1.5, 25) : ctx.num(2, 45));
    if (!before(ackAt)) return;
    e.ack_by = who;
    e.ack_at = ackAt;
    var id = e.id;
    act(who, e.ack_at, 'POST', '/api/hw/acs/events/' + id + '/ack', 200, null, ctx.int(6, 25));
  });

  // ================================================================ device communication history (hardware/devices.js)
  var commission = '2026-09-10';
  devices.forEach(function (d) {
    var t = S(commission + ' 08:15:00', ctx.int(5, 900));
    var conf = d.conn_config || '';
    if (/sim_profile=offline/.test(conf)) devLog(d.id, t, 'offline', 'simulator profile: offline');
    else if (/driver=real/.test(conf)) devLog(d.id, t, 'offline', 'connect ECONNREFUSED 127.0.0.1:1502');
    else devLog(d.id, t, 'online', 'state unknown -> online');
  });
  // drop-outs of field probes and stations (radio, power), as the CPS watchdog saw them
  var sensorDevs = devices.filter(function (d) { return d.sensor_id && d.status === 'active'; });
  datesFrom('2026-09-12', NOW.slice(0, 10)).forEach(function (d) {
    var n = ctx.chance(0.75) ? ctx.int(1, 3) : 0;
    for (var i = 0; i < n; i++) {
      var dv = ctx.pick(sensorDevs);
      var poll = Number(dv.poll_s) || 600;
      var t0 = ctx.at(d, 0, 23);
      var tl = S(t0, 1.5 * poll + 60 + ctx.int(5, 60));
      if (!before(tl)) continue;
      devLog(dv.id, tl, 'late', 'state online -> late');
      if (ctx.chance(0.45)) {
        var to = S(t0, Math.max(600, 3 * poll) + ctx.int(5, 90));
        var tb = M(to, ctx.int(25, 420));
        if (!before(tb)) continue;
        devLog(dv.id, to, 'offline', 'state late -> offline');
        devLog(dv.id, tb, 'online', 'state offline -> online');
      } else {
        var tb2 = S(tl, ctx.int(120, 1500));
        if (before(tb2)) devLog(dv.id, tb2, 'online', 'state late -> online');
      }
    }
  });
  // the Modbus TCP bench unit is only reachable while its test program runs
  var lab = devByNo['MB-LAB'];
  if (lab) {
    ['2026-09-22', '2026-10-13', '2026-11-11', '2026-12-03'].forEach(function (d) {
      var t1 = ctx.at(d, 9, 11), t2 = M(t1, ctx.int(70, 190));
      devLog(lab.id, t1, 'online', 'state offline -> online');
      var tt = M(t1, ctx.int(5, 40));
      devLog(lab.id, tt, 'test_ok', 'Modbus TCP read of holding register 0 = ' + ctx.int(180, 980), ctx.int(3, 14), U.admin);
      act(U.admin, tt, 'POST', '/api/hw/devices/' + lab.id + '/test', 200, null, ctx.int(20, 60));
      devLog(lab.id, t2, 'offline', 'connect ECONNREFUSED 127.0.0.1:1502');
    });
  }
  // connection tests and restarts from the server console
  var testable = devices.filter(function (d) { return !/driver=real/.test(d.conn_config || ''); });
  datesFrom('2026-09-10', NOW.slice(0, 10)).forEach(function (d) {
    if (dow(d) === 0 || !ctx.chance(0.7)) return;
    var who = ctx.chance(0.7) ? U.acs_operator : ctx.chance(0.5) ? U.tech_div : U.admin;
    var n = ctx.int(1, 3);
    for (var i = 0; i < n; i++) {
      var dv = ctx.pick(testable);
      var t = ctx.at(d, 8, 17);
      var off = /sim_profile=offline/.test(dv.conn_config || '');
      if (off) devLog(dv.id, t, 'test_failed', 'Simulated device does not answer', undefined, who);
      else devLog(dv.id, t, 'test_ok', 'Simulated device answered', 20 + (dv.id * 13) % 90, who);
      act(who, S(t, 0), 'POST', '/api/hw/devices/' + dv.id + '/test', 200, null, ctx.int(12, 60));
      if (off && ctx.chance(0.6)) {
        var tr = M(t, ctx.num(1, 4));
        devLog(dv.id, tr, 'restart', 'Simulated device restarted', undefined, who);
        act(who, tr, 'POST', '/api/hw/devices/' + dv.id + '/restart', 200, null, ctx.int(10, 40));
      }
    }
    if (ctx.chance(0.12)) {
      var rd = ctx.pick(testable.filter(function (x) { return !/sim_profile=offline/.test(x.conn_config || ''); }));
      var trs = ctx.at(d, 8, 17);
      devLog(rd.id, trs, 'restart', 'Simulated device restarted', undefined, who);
      act(who, trs, 'POST', '/api/hw/devices/' + rd.id + '/restart', 200, null, ctx.int(10, 40));
    }
  });

  // ================================================================ decision support history (cps/lib/advice.js)
  var recs = [];
  function rec(o) { recs.push(o); return o; }
  var RICE = fields.filter(function (f) { return f.crop === 'rice'; });
  var WHEAT = fields.filter(function (f) { return f.crop === 'wheat'; });
  var agro = U.agronomist;
  // harvest windows of the rice fields (MES harvest assessment), from the recorded harvests
  harvests.filter(function (h) { return h.crop === 'rice' && h.d >= '2026-09-08'; }).forEach(function (h, i) {
    if (i % 3 === 2) return;
    var f = FB[h.field_id];
    var created = ctx.at(ctx.addDays(h.d, -ctx.int(2, 4)), 6, 9);
    var rain = ctx.int(0, 2);
    var lodging = ctx.int(1, 13);
    var yv = r(Number(h.net_kg) / 1000 / f.area_ha * ctx.num(0.95, 1.06), 2);
    var prod = r(yv * f.area_ha, 1);
    var o = rec({ category: 'harvest', fingerprint: 'harvest:' + f.soil_no, field_id: f.id, priority: rain || lodging > 10 ? 'high' : 'medium',
      title: 'Harvest ' + f.soil_no + ' now',
      rationale: 'Measured: maturity ' + ctx.int(88, 97) + ' %, grain moisture ' + r(Number(h.moisture_pct) + ctx.num(0.3, 1.8), 1) + ' %, lodging ' + lodging + ' % (MES harvest assessment). ' +
        'Forecast: ' + rain + ' rainy day(s) in the next 3 days. Predicted yield ' + yv + ' t/ha (' + prod + ' t).',
      basis: 'mixed', method: 'rule (harvest window)', action: 'Schedule a combine and grain trucks for ' + f.area_ha + ' ha', quantity: prod, unit: 't',
      expected_gain: rain ? 'avoids rain losses and drying costs' : 'keeps grain quality', days: 3, created: created });
    if (i % 7 === 4) {
      o.status = 'dismissed'; o.decided_by = agro; o.decided_at = M(created, ctx.int(60, 240));
      o.note = 'Combine busy on the neighbouring field; ' + f.soil_no + ' harvested on ' + h.d;
    } else {
      o.status = 'done'; o.accept_by = agro; o.accept_at = M(created, ctx.int(30, 150)); o.decided_by = agro;
      o.decided_at = ctx.at(h.d, 17, 19); o.note = 'Harvested ' + h.d + ' (' + h.harvest_no + ', ' + r(Number(h.net_kg) / 1000, 1) + ' t net)';
    }
  });
  // irrigation of the young wheat (soil moisture below 20 %), water shared by linear programming
  var cap = (820 + 760) * 8 * 0.5;
  ['2026-10-19', '2026-10-27', '2026-11-03', '2026-11-12', '2026-11-20'].forEach(function (d, k) {
    var group = ctx.shuffle(WHEAT).slice(0, ctx.int(2, 3));
    var needs = group.map(function (f) { var mo = ctx.num(16.2, 19.8, 1); var mm = (28 - mo) / 100 * 400; return { f: f, mo: mo, mm: mm, m3: mm * 10 * f.area_ha }; });
    var left = cap;
    needs.forEach(function (n, j) {
      var given = Math.min(n.m3, Math.max(0, left)); left -= given;
      var full = given >= n.m3 * 0.99;
      var created = ctx.at(d, 6, 8);
      var probe = 'SM-' + n.f.soil_no.slice(2);
      var yv = r(n.f.potential_yield * ctx.num(0.86, 0.97), 2);
      var o = rec({ category: 'irrigation', fingerprint: 'irrigation:' + n.f.soil_no, field_id: n.f.id, priority: n.mo < 18 ? 'high' : 'medium',
        title: 'Irrigate ' + n.f.soil_no + ' · ' + Math.round(n.mm) + ' mm (' + fmtN(given) + ' m³)' + (full ? '' : given > 0 ? ' - partly, capacity shared' : ' - no free pumping capacity today'),
        rationale: 'Measured: soil moisture ' + n.mo + ' % at probe ' + probe + ' (' + created.slice(5, 16) + '), below the 20 % limit for wheat. Forecast: ' + ctx.int(0, 2) +
          ' day(s) with rain in the next 7 days. Water allocated by linear programming over ' + needs.length + ' field(s) sharing ' + fmtN(cap) +
          ' m³ of free pumping capacity today (' + fmtN(given) + ' of ' + fmtN(n.m3) + ' m³ needed).',
        basis: 'mixed', method: 'linear programming', action: 'Open the field inlet and apply ' + Math.round(n.mm) + ' mm; check the probe reading afterwards',
        quantity: Math.round(given), unit: 'm3', expected_gain: 'avoids about 5 % yield loss (' + r(0.05 * yv * n.f.area_ha, 1) + ' t)', days: 2, created: created });
      if ((k + j) % 4 === 3) { o.status = 'expired'; o.decided_at = M(created, ctx.int(20, 40) * 60); o.note = 'Condition no longer present'; }
      else {
        o.status = 'done'; o.accept_by = agro; o.accept_at = M(created, ctx.int(25, 90)); o.decided_by = agro;
        o.decided_at = M(o.accept_at, ctx.int(240, 600)); o.note = 'Booster B1 run; ' + Math.round(n.mm) + ' mm applied, probe back at ' + ctx.num(25, 29, 1) + ' %';
      }
    });
  });
  // nitrogen on the wheat
  ctx.shuffle(WHEAT).slice(0, 5).forEach(function (f, i) {
    var d = ['2026-11-14', '2026-11-19', '2026-11-25', '2026-12-01', '2026-12-04'][i];
    var spad = ctx.num(31.2, 34.6, 1);
    var nRate = Math.max(20, Math.min(60, Math.round((42 - spad) * 5 / 5) * 5));
    var urea = nRate / 0.46 * f.area_ha;
    var created = ctx.at(d, 6, 9);
    var o = rec({ category: 'fertilization', fingerprint: 'nitrogen:' + f.soil_no, field_id: f.id, priority: 'medium',
      title: 'Nitrogen top-dressing on ' + f.soil_no + ' · ' + nRate + ' kg N/ha',
      rationale: 'Measured: SPAD ' + spad + ' below 35, SPAD down ' + ctx.num(0.8, 2.6, 1) + ' since the previous survey. Stage Emergence, ' + ctx.int(8, 16) +
        ' % of the season: still responsive to nitrogen.',
      basis: 'measured', method: 'rule (SPAD / N diagnosis)', action: 'Apply ' + fmtN(urea) + ' kg urea (46 % N) on ' + f.area_ha + ' ha',
      quantity: Math.round(urea), unit: 'kg', expected_gain: 'about +6 % yield (response model)', days: 7, created: created });
    if (i % 2 === 0) { o.status = 'dismissed'; o.decided_by = agro; o.decided_at = M(created, ctx.int(90, 300)); o.note = 'Deferred to spring regrowth: winter wheat takes up little nitrogen before winter'; }
    else { o.status = 'expired'; o.decided_at = M(created, ctx.int(7 * 24 * 60 - 300, 7 * 24 * 60 + 300)); o.note = 'Condition no longer present'; }
  });
  // pests and diseases
  [['2026-09-03', 'rice', 'Brown planthopper'], ['2026-09-06', 'rice', 'Rice blast'], ['2026-09-15', 'rice', 'Sheath blight'], ['2026-09-21', 'rice', 'Rice stem borer'],
    ['2026-11-08', 'wheat', 'Wheat aphid'], ['2026-11-22', 'wheat', 'Powdery mildew'], ['2026-11-29', 'wheat', 'Wheat aphid']].forEach(function (x, i) {
    var pc = pests.filter(function (p) { return p.name === x[2]; })[0];
    var f = ctx.pick(x[1] === 'rice' ? RICE : WHEAT);
    var dose = Number(pc.dose_per_ha) * f.area_ha;
    var present = i % 2 === 0;
    var nb = ctx.chance(0.6) ? [ctx.pick(x[1] === 'rice' ? RICE : WHEAT).soil_no] : [];
    var created = ctx.at(x[0], 6, 9);
    var o = rec({ category: 'pest_control', fingerprint: 'pest:' + f.soil_no + ':' + pc.name, field_id: f.id, priority: present ? 'high' : 'medium',
      title: (pc.category === 'disease' ? 'Disease control' : 'Pest control') + ' on ' + f.soil_no + ' · ' + pc.name,
      rationale: (present ? 'Measured: ' + pc.name + ' recorded on this field (' + ctx.int(20, 260) + ' m² damaged). ' : '') +
        (nb.length ? 'Measured: present on neighbouring field(s) ' + nb.join(', ') + '. ' : '') +
        'Predicted: risk ' + ctx.int(62, 88) + ' now and ' + ctx.int(70, 95) + ' in 7 days (pest risk model: temperature against the ' + Number(pc.optimum_temp) + ' C optimum, humidity, spread).',
      basis: present || nb.length ? 'mixed' : 'predicted', method: 'pest risk model',
      action: pc.control_measure + ' - ' + pc.pesticide + ' ' + r(dose, 2) + ' ' + pc.dose_unit + ' (' + Number(pc.dose_per_ha) + ' ' + pc.dose_unit + '/ha)',
      quantity: r(dose, 2), unit: pc.dose_unit, expected_gain: 'protects up to ' + (pc.category === 'disease' ? 15 : 10) + ' % of the yield', days: 5, created: created });
    if (i === 3) { o.status = 'expired'; o.decided_at = M(created, ctx.int(30, 60) * 60); o.note = 'Condition no longer present'; }
    else if (i === 6) { o.status = 'dismissed'; o.decided_by = agro; o.decided_at = M(created, ctx.int(60, 200)); o.note = 'Scouting found ' + ctx.int(80, 190) + ' aphids per 100 tillers, below the spray threshold'; }
    else {
      o.status = 'done'; o.accept_by = agro; o.accept_at = M(created, ctx.int(20, 120)); o.decided_by = agro;
      o.decided_at = ctx.at(ctx.addDays(created.slice(0, 10), ctx.int(1, 2)), 14, 18); o.note = pc.pesticide + ' applied on ' + f.area_ha + ' ha by the plant protection team';
    }
  });
  // weeds on the young wheat
  ctx.shuffle(WHEAT).slice(0, 4).forEach(function (f, i) {
    var cov = ctx.int(13, 24);
    var created = ctx.at(['2026-11-10', '2026-11-16', '2026-11-24', '2026-12-02'][i], 6, 9);
    var sp = ctx.pick(['Wild oat', 'Blackgrass', 'Chickweed', 'Shepherd\'s purse']);
    var o = rec({ category: 'weeding', fingerprint: 'weeding:' + f.soil_no, field_id: f.id, priority: cov >= 20 ? 'high' : 'medium',
      title: 'Weed control on ' + f.soil_no + ' · ' + sp,
      rationale: 'Measured: weed survey ' + ctx.addDays(created.slice(0, 10), -ctx.int(1, 3)) + ' found ' + cov + ' % ground cover (' + sp + '); the action threshold is 12 %.',
      basis: 'measured', method: 'rule (weed threshold)', action: 'Selective herbicide against grass weeds before jointing', quantity: f.area_ha, unit: 'ha',
      expected_gain: 'avoids about ' + Math.round(Math.min(20, cov * 0.6)) + ' % yield loss', days: 10, created: created });
    if (i === 2) { o.status = 'dismissed'; o.decided_by = U.tech_div; o.decided_at = M(created, ctx.int(120, 400)); o.note = 'Herbicide moved to early spring: soil too wet for the sprayer'; }
    else { o.status = 'done'; o.accept_by = agro; o.accept_at = M(created, ctx.int(30, 120)); o.decided_by = agro; o.decided_at = ctx.at(ctx.addDays(created.slice(0, 10), ctx.int(2, 4)), 13, 17); o.note = 'Sprayed ' + f.area_ha + ' ha'; }
  });
  // greenhouse climate (the ACS programs usually handled it first)
  [['2026-09-14', 'GH-A', 1, 'temperature', 'Ventilate / shade GH-A', 'air temperature 33.4 C above the 32 C target', 'Open the roof vents and draw the shade screen'],
    ['2026-09-27', 'GH-B', 2, 'humidity', 'Reduce humidity in GH-B', 'humidity 88.6 % above 85 % (disease risk)', 'Ventilate for 30 min and stop misting'],
    ['2026-11-12', 'GH-B', 2, 'temperature', 'Heat GH-B', 'air temperature 10.9 C below the 12 C target', 'Close the vents and start the heater'],
    ['2026-11-26', 'GH-A', 1, 'temperature', 'Heat GH-A', 'air temperature 14.2 C below the 15 C target', 'Close the vents and start the heater'],
    ['2026-12-05', 'GH-A', 1, 'co2', 'Ventilate GH-A (CO2)', 'CO2 1562 ppm above 1500 ppm', 'Open the vents for air exchange']].forEach(function (x, i) {
    var created = ctx.at(x[0], x[3] === 'temperature' && x[4].indexOf('Heat') === 0 ? 5 : 11, x[3] === 'temperature' && x[4].indexOf('Heat') === 0 ? 7 : 14);
    var o = rec({ category: 'greenhouse', fingerprint: 'greenhouse:' + x[1] + ':' + x[3], greenhouse_id: x[2], priority: x[3] === 'temperature' ? 'high' : 'medium',
      title: x[4], rationale: 'Measured: ' + x[5] + ' (GHS-' + x[1].slice(3) + ', ' + created.slice(11, 16) + ').', basis: 'measured', method: 'rule (greenhouse targets)',
      action: x[6] + ' - done by the greenhouse operator; CPS does not switch equipment', quantity: null, unit: null, expected_gain: 'keeps seedlings within target climate', days: 1, created: created });
    if (i % 2 === 0) { o.status = 'expired'; o.decided_at = M(created, ctx.int(20, 50)); o.note = 'Condition no longer present'; }
    else { o.status = 'dismissed'; o.decided_by = agro; o.decided_at = M(created, ctx.int(8, 30)); o.note = 'The ACS program ' + (x[1] === 'GH-A' ? 'GHA' : 'GHB') + (x[3] === 'humidity' ? '-RH' : '-HEAT') + ' already handles it'; }
  });
  // probes without data
  ['SM-27', 'SM-33', 'MS-03', 'SM-41'].forEach(function (no, i) {
    var dv = devByNo[no];
    if (!dv) return;
    var created = ctx.at(['2026-09-19', '2026-10-23', '2026-11-15', '2026-12-03'][i], 7, 10);
    var o = rec({ category: 'sensor', fingerprint: 'sensor:' + no + ':offline', sensor_id: dv.sensor_id, field_id: no.indexOf('SM-') === 0 ? Number(no.slice(3)) : null, priority: 'medium',
      title: 'Inspect sensor ' + no + ' (no data)', rationale: 'Measured: no reading since ' + M(created, -ctx.int(130, 400)) + '. Field decisions that rely on this probe use older data.',
      basis: 'measured', method: 'rule (device watchdog)', action: 'Check power, antenna and gateway channel; replace the probe if needed', quantity: null, unit: null, expected_gain: null, days: 3, created: created });
    if (i === 2) { o.status = 'expired'; o.decided_at = M(created, ctx.int(40, 120)); o.note = 'Condition no longer present'; }
    else { o.status = 'done'; o.accept_by = U.tech_div; o.accept_at = M(created, ctx.int(15, 60)); o.decided_by = U.tech_div; o.decided_at = M(o.accept_at, ctx.int(90, 300)); o.note = ctx.pick(['Antenna cable reconnected', 'Battery pack replaced', 'Probe reseated after the tillage']); }
  });
  // frost and the yield gap
  [['2026-11-17', 'wheat', -1.4], ['2026-12-07', 'wheat', -3.2]].forEach(function (x, i) {
    var exposed = ctx.shuffle(WHEAT).slice(0, ctx.int(6, 12)).sort(function (a, b) { return a.id - b.id; });
    var created = ctx.at(x[0], 6, 8);
    var o = rec({ category: 'frost', fingerprint: 'frost:' + x[1], field_id: null, priority: x[2] < -2 ? 'high' : 'medium',
      title: 'Frost protection for ' + exposed.length + ' ' + x[1] + ' field(s)',
      rationale: 'Forecast: minimum ' + x[2] + ' C in the next 7 days while ' + exposed.map(function (f) { return f.soil_no; }).join(', ') + ' are in a sensitive stage.',
      basis: 'predicted', method: 'rule (frost risk)', action: 'Irrigate the evening before and avoid nitrogen until it is over',
      quantity: r(exposed.reduce(function (a, f) { return a + f.area_ha; }, 0), 2), unit: 'ha', expected_gain: 'avoids frost damage', days: 3, created: created });
    if (i === 0) { o.status = 'done'; o.accept_by = agro; o.accept_at = M(created, ctx.int(30, 90)); o.decided_by = agro; o.decided_at = ctx.at(x[0], 19, 21); o.note = 'Evening irrigation done on the exposed strips'; }
    else { o.status = 'expired'; o.decided_at = ctx.at(ctx.addDays(x[0], 2), 6, 8); o.note = 'Condition no longer present'; }
  });
  [RICE[3], WHEAT[9]].forEach(function (f, i) {
    var pct = -ctx.int(13, 19);
    var created = ctx.at(i === 0 ? '2026-09-04' : '2026-11-27', 6, 8);
    var o = rec({ category: 'yield_gap', fingerprint: 'yieldgap:' + f.soil_no, field_id: f.id, priority: 'low',
      title: 'Yield on ' + f.soil_no + ' predicted ' + Math.abs(pct) + ' % below plan',
      rationale: 'Predicted: ' + r(f.potential_yield * (1 + pct / 100) * 0.92, 2) + ' t/ha against the planned ' + r(f.potential_yield * 0.92, 2) + ' t/ha. Limiting factors: ' +
        'growth ' + ctx.num(0.86, 0.93, 3) + ', water ' + ctx.num(0.9, 0.96, 3) + '.', basis: 'predicted', method: 'CPS factor model',
      action: 'Review the field with the team leader; correct the limiting factors or update the plan expectation', quantity: null, unit: null, expected_gain: null, days: 14, created: created });
    o.status = 'expired'; o.decided_at = ctx.at(ctx.addDays(created.slice(0, 10), ctx.int(4, 9)), 6, 8); o.note = 'Condition no longer present';
  });
  // only closed history, decided well before "now"
  recs = recs.filter(function (o) { return o.decided_at && o.decided_at <= '2026-12-10 23:59:59'; });
  recs.sort(function (a, b) { return a.created < b.created ? -1 : a.created > b.created ? 1 : 0; });
  var recBase = Number((await q('SELECT COALESCE(MAX(id), 0) AS m FROM cps_recommendations'))[0].m);
  var recN = Number((await q("SELECT COUNT(*) AS n FROM cps_recommendations WHERE rec_no LIKE 'REC-2026-%'"))[0].n);
  var recRows = recs.map(function (o, i) {
    var id = recBase + i + 1;
    var lastRefresh = o.accept_at || (o.status === 'expired' ? o.decided_at : o.decided_at);
    var refreshed = o.status === 'expired' ? M(o.decided_at, -ctx.int(5, 30)) : M(lastRefresh, -ctx.int(2, 25));
    if (refreshed < o.created) refreshed = o.created;
    if (o.accept_by) act(o.accept_by, o.accept_at, 'POST', '/api/cps/recommendations/' + id + '/decide', 200, { decision: 'accept' }, ctx.int(15, 60));
    if (o.status === 'done') act(o.decided_by, o.decided_at, 'POST', '/api/cps/recommendations/' + id + '/decide', 200, { decision: 'done', note: o.note }, ctx.int(15, 60));
    if (o.status === 'dismissed') act(o.decided_by, o.decided_at, 'POST', '/api/cps/recommendations/' + id + '/decide', 200, { decision: 'dismiss', note: o.note }, ctx.int(15, 60));
    return { id: id, rec_no: 'REC-2026-' + String(recN + i + 1).padStart(4, '0'), category: o.category, fingerprint: o.fingerprint, field_id: o.field_id || null,
      greenhouse_id: o.greenhouse_id || null, sensor_id: o.sensor_id || null, priority: o.priority, title: o.title, rationale: o.rationale, basis: o.basis, method: o.method,
      action: o.action, quantity: o.quantity === null || o.quantity === undefined ? null : o.quantity, unit: o.unit || null, expected_gain: o.expected_gain || null,
      status: o.status, created_at: o.created, refreshed_at: refreshed, valid_until: ctx.addDays(refreshed.slice(0, 10), o.days),
      decided_by: o.status === 'expired' ? null : o.decided_by, decided_at: o.decided_at, decision_note: o.note };
  });
  // the agronomist refreshes the list now and then (the server does it on its own too)
  datesFrom('2026-09-02', '2026-12-10').forEach(function (d) { if (dow(d) !== 0 && ctx.chance(0.3)) act(agro, ctx.at(d, 7, 10), 'POST', '/api/cps/recommendations/refresh', 200, null, ctx.int(400, 2600)); });

  // ================================================================ recorded simulations (cps/routes/predict.js)
  var sims = [];
  function hashS(s) { var h = 2166136261; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function lcg(seed) { var s = seed >>> 0 || 1; return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  function gauss(rand) { var u = Math.max(1e-9, rand()); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); }
  function pctl(v, p) { var s = v.slice().sort(function (a, b) { return a - b; }); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
  var WEATHER = { normal: { label: 'Normal season', mean: 1.0, sd: 0.04, pest: 1.0 }, dry: { label: 'Dry season', mean: 0.97, sd: 0.06, pest: 0.85 },
    wet: { label: 'Wet season', mean: 0.97, sd: 0.05, pest: 1.35 }, warm: { label: 'Warm season (+2 C)', mean: 0.96, sd: 0.05, pest: 1.2 }, cold: { label: 'Cold spell', mean: 0.93, sd: 0.06, pest: 0.8 } };
  var IRR = { deficit: { label: 'Deficit irrigation', normal: 0.97, dry: 0.86, m3: 1200 }, normal: { label: 'Standard schedule', normal: 1.0, dry: 0.93, m3: 2000 }, full: { label: 'Full irrigation', normal: 1.01, dry: 0.99, m3: 2800 } };
  var PEST = { none: { label: 'No control', keep: 0 }, standard: { label: 'Standard control', keep: 0.6 }, intensive: { label: 'Intensive control', keep: 0.85 } };
  var BASE_N = { rice: 150, wheat: 120 };
  var COST = { n: PR.nitrogen_kg, water: PR.irrigation_water_m3, weeding: PR.weeding_ha, base: { rice: PR.rice_base_cost_ha, wheat: PR.wheat_base_cost_ha },
    pest: { none: 0, standard: PR.pest_standard_ha, intensive: PR.pest_intensive_ha } };
  function nCurve(n) { return 1 - 0.32 * Math.exp(-n / 85); }
  var fieldState = {};
  fields.forEach(function (f) {
    fieldState[f.id] = { land_grade: r(1 - 0.06 * (Number(f.grade) - 1), 3), growth: ctx.num(0.9, 1.03, 3), weather: ctx.num(0.95, 1, 3), pests: ctx.num(0.9, 0.99, 3),
      weeds: ctx.num(0.93, 0.99, 3), score: ctx.int(10, 60) };
  });
  // the scenario simulator of cps/lib/scenario.js on the farm state of the day it was run
  function scenario(crop, runs, list) {
    var fs = fields.filter(function (f) { return f.crop === crop; });
    var area = fs.reduce(function (a, f) { return a + f.area_ha; }, 0);
    var res = list.map(function (sc0, i) {
      var sc = { name: sc0.name || 'Scenario ' + (i + 1), weather: sc0.weather || 'normal', irrigation: sc0.irrigation || 'normal',
        n_rate: sc0.n_rate === undefined ? -1 : sc0.n_rate, pest_control: sc0.pest_control || 'standard', weeding: sc0.weeding === undefined ? true : sc0.weeding };
      var w = WEATHER[sc.weather], ir = IRR[sc.irrigation], pc = PEST[sc.pest_control];
      var rand = lcg(hashS(JSON.stringify(sc) + crop + fs.length));
      var prod = [], perField = fs.map(function () { return 0; }), water = 0, cost = 0;
      fs.forEach(function (f) {
        var nRate = sc.n_rate >= 0 ? sc.n_rate : BASE_N[f.crop];
        var m3 = ir.m3 * (f.crop === 'rice' ? 2.5 : 1) * (sc.weather === 'dry' ? 1.25 : sc.weather === 'wet' ? 0.7 : 1);
        water += m3 * f.area_ha;
        cost += f.area_ha * (COST.base[f.crop] + nRate * COST.n + m3 * COST.water + COST.pest[sc.pest_control] + (sc.weeding ? COST.weeding : 0));
      });
      for (var k = 0; k < runs; k++) {
        var season = w.mean + w.sd * gauss(rand);
        var total = 0;
        fs.forEach(function (f, j) {
          var st = fieldState[f.id];
          var nRate = sc.n_rate >= 0 ? sc.n_rate : BASE_N[f.crop];
          var pressure = Math.min(0.3, (st.score / 100 * 0.18 + (1 - st.pests)) * w.pest);
          var y = f.potential_yield * st.land_grade * st.growth * st.weather * (sc.weather === 'dry' ? ir.dry : ir.normal) *
            (sc.weather === 'wet' && sc.irrigation === 'full' ? 0.98 : 1) * nCurve(nRate) / nCurve(BASE_N[f.crop]) * (1 - pressure * (1 - pc.keep)) *
            (1 - (1 - st.weeds) * (sc.weeding ? 0.2 : 1)) * season * (1 + 0.03 * gauss(rand));
          perField[j] += y; total += y * f.area_ha;
        });
        prod.push(total);
      }
      var mean = prod.reduce(function (a, b) { return a + b; }, 0) / runs;
      var revenue = fs.reduce(function (a, f, j) { return a + perField[j] / runs * f.area_ha * VALUE[f.cultivar_id]; }, 0);
      return { name: sc.name, settings: sc, labels: { weather: w.label, irrigation: ir.label, pest_control: pc.label },
        production_t: { p10: r(pctl(prod, 0.1)), p50: r(pctl(prod, 0.5)), p90: r(pctl(prod, 0.9)), mean: r(mean) },
        yield_t_ha: r(mean / area, 2), water_m3: Math.round(water), revenue: Math.round(revenue), cost: Math.round(cost), margin: Math.round(revenue - cost),
        margin_per_ha: Math.round((revenue - cost) / area), fields: fs.map(function (f, j) { return { id: f.id, soil_no: f.soil_no, yield_t_ha: r(perField[j] / runs, 2) }; }) };
    });
    var base = res[0];
    res.forEach(function (x) { x.vs_first = { production_pct: r((x.production_t.mean / base.production_t.mean - 1) * 100), margin: x.margin - base.margin }; });
    var best = res.slice().sort(function (a, b) { return b.margin - a.margin; })[0];
    return { crop: crop, runs: runs, fields: fs.length, area_ha: r(area, 2), scenarios: res, best: best.name, basis: 'simulated' };
  }
  [['2026-09-05', 'rice', U.agronomist, 'Rice: late-season rain against standard practice', [{ name: 'Current practice' }, { name: 'Wet late season', weather: 'wet' }, { name: 'Wet + intensive control', weather: 'wet', pest_control: 'intensive' }]],
    ['2026-10-02', 'wheat', U.agronomist, 'Winter wheat: nitrogen rates', [{ name: 'Current practice' }, { name: 'N 90 kg/ha', n_rate: 90 }, { name: 'N 150 kg/ha', n_rate: 150 }, { name: 'N 180 kg/ha', n_rate: 180 }]],
    ['2026-10-09', 'wheat', U.planner, 'Wheat 2027: irrigation levels in a dry year', [{ name: 'Standard, normal year' }, { name: 'Deficit, dry year', weather: 'dry', irrigation: 'deficit' }, { name: 'Standard, dry year', weather: 'dry' }, { name: 'Full, dry year', weather: 'dry', irrigation: 'full' }]],
    ['2026-11-06', 'rice', U.planner, 'Rice 2027: pest control intensity', [{ name: 'Standard control' }, { name: 'No control', pest_control: 'none' }, { name: 'Intensive control', pest_control: 'intensive' }]],
    ['2026-11-20', 'wheat', U.agronomist, 'Wheat: cold spell after a warm autumn', [{ name: 'Current practice' }, { name: 'Cold spell', weather: 'cold' }, { name: 'Warm season', weather: 'warm' }]],
    ['2026-12-02', 'rice', U.director, 'Rice 2027: weeding and nitrogen savings', [{ name: 'Current practice' }, { name: 'No weeding', weeding: false }, { name: 'N 120 kg/ha', n_rate: 120 }, { name: 'N 120, no weeding', n_rate: 120, weeding: false }]],
    ['2026-12-09', 'wheat', U.director, 'Wheat 2027: warm season with full irrigation', [{ name: 'Current practice' }, { name: 'Warm, standard', weather: 'warm' }, { name: 'Warm, full irrigation', weather: 'warm', irrigation: 'full' }]]
  ].forEach(function (x) {
    var out = scenario(x[1], 300, x[4]);
    var t = ctx.at(x[0], 9, 16);
    var note = x[2] === U.director ? 'for the 2027 annual plan discussion' : null;
    sims.push({ kind: 'scenario', title: x[3], params: { crop: out.crop, runs: out.runs, scenarios: out.scenarios.map(function (s) { return s.settings; }) },
      summary: out.scenarios.map(function (s) { return { name: s.name, production_t: s.production_t.mean, p10: s.production_t.p10, p90: s.production_t.p90, margin: s.margin }; }),
      result: out, plan: null, note: note, by: x[2], at: t });
    act(x[2], t, 'POST', '/api/cps/scenarios', 200, { crop: x[1], runs: 300, scenarios: x[4], record: true, title: x[3], note: note || undefined }, ctx.int(700, 2400));
  });
  // production plan simulations (Monte-Carlo of the MES plan variants)
  plans.slice(0, 4).forEach(function (p, i) {
    var t = ctx.at(ctx.addDays(p.ps, -ctx.int(1, 3)), 9, 16);
    if (t < START || !before(t)) return;
    var yt = Number(p.expected_yield_t) || 20;
    var rand = lcg(p.id * 7919);
    var crops = p.department_id === 5 || p.department_id === 6 ? ['rice'] : p.department_id === 7 || p.department_id === 8 ? ['wheat'] : ['rice', 'wheat'];
    var yields = crops.map(function (c) { var m = yt / crops.length; return { crop: c, p10: r(m * 0.9), p50: r(m * (0.99 + rand() * 0.02)), p90: r(m * 1.08), mean: r(m * (0.985 + rand() * 0.02)) }; });
    var cost = Number(p.expected_cost) || 0, rev = Number(p.expected_revenue) || 0;
    var mean = Math.round(rev - cost), sd = Math.round(Math.abs(rev) * 0.05 + 50);
    var lo = mean - 2.2 * sd, width = 4.4 * sd / 12;
    var counts = [2, 6, 15, 31, 52, 70, 74, 63, 45, 26, 11, 5];
    var histogram = counts.map(function (n, k) { return { from: Math.round(lo + k * width), to: Math.round(lo + (k + 1) * width), count: n }; });
    var result = { yields: yields, profit: { mean: mean, sd: sd, p10: Math.round(mean - 1.28 * sd), p90: Math.round(mean + 1.28 * sd), histogram: histogram }, runs: 400,
      plan: { id: p.id, variant_name: p.variant_name, plan_type: p.plan_type, status: p.status, period_start: p.ps, period_end: p.pe, expected_cost: cost, expected_revenue: rev,
        mech_ratio: Number(p.mech_ratio), revenue_share: r(ctx.num(0.6, 0.95, 3), 3) },
      compare: [{ id: p.id, name: p.variant_name, profit_mean: mean, profit_p10: Math.round(mean - 1.28 * sd), profit_p90: Math.round(mean + 1.28 * sd), yield_t: r(yields.reduce(function (a, y) { return a + y.mean; }, 0)) }] };
    var who = i % 2 ? U.planner : U.director;
    var title = 'Plan simulation · ' + p.plan_type + ' plan ' + p.ps + ' .. ' + p.pe + ' · ' + p.variant_name;
    sims.push({ kind: 'plan', title: title, params: { production_plan_id: p.id }, summary: null, result: result, plan: p.id, note: null, by: who, at: t });
    act(who, t, 'POST', '/api/cps/simulations', 200, { kind: 'plan', title: title, params: { production_plan_id: p.id }, result: result, production_plan_id: p.id, note: '' }, ctx.int(40, 120));
  });
  // response measures for the growth period
  var MEAS = [{ key: 'n_topdress', label: 'N top-dressing 40 kg/ha' }, { key: 'irrigation', label: 'Supplementary irrigation 30 mm' },
    { key: 'pest_control', label: 'Integrated pest control' }, { key: 'cold_protection', label: 'Deep-water / mulch cold protection' }];
  var MY = { n_topdress: 1.06, irrigation: null, pest_control: null, cold_protection: 1.03 };
  [['2026-09-08', 'rice', ['n_topdress', 'pest_control']], ['2026-11-13', 'wheat', ['irrigation']], ['2026-11-28', 'wheat', ['cold_protection', 'n_topdress']], ['2026-12-08', 'wheat', ['irrigation', 'cold_protection']]]
    .forEach(function (x) {
      var cv = cultivars.filter(function (c) { return c.crop === x[1]; });
      var py = r(cv.reduce(function (a, c) { return a + Number(c.potential_yield); }, 0) / cv.length, 2);
      var ws = ctx.num(0.01, 0.08, 3), pl = ctx.num(0.005, 0.04, 3);
      var yb = r(py * (1 - pl) * (1 - ws), 2);
      var yf = (1 - pl) * (1 - ws);
      x[2].forEach(function (k) { if (k === 'pest_control') yf /= 1 - pl; else if (k === 'irrigation') yf /= 1 - ws; else yf *= MY[k]; });
      var series = [];
      var leaf = x[1] === 'rice' ? 12.4 : 3.1, till = x[1] === 'rice' ? 18.2 : 2.4;
      var boost = (x[2].indexOf('n_topdress') >= 0 ? 0.1 : 0) + (x[2].indexOf('irrigation') >= 0 ? 0.05 : 0);
      for (var dd = 1; dd <= 45; dd++) {
        var gl = x[1] === 'rice' ? 0.06 : 0.035, gt = x[1] === 'rice' ? 0.12 : 0.06;
        series.push({ day: dd, leaf_base: r(leaf + gl * dd * (1 - ws), 2), leaf_measure: r(leaf + gl * dd * (1 + boost * 0.2), 2),
          tiller_base: r(till + gt * dd * (1 - ws), 2), tiller_measure: r(till + gt * dd * (1 + boost), 2) });
      }
      var out = { series: series, yield_base: yb, yield_measure: r(py * yf, 2), measures: MEAS, stress: { water_stress: ws, pest_loss: pl },
        inputs: { soil_moisture: ctx.num(17, 27, 1), water_level_cm: x[1] === 'rice' ? ctx.num(0.5, 4, 1) : 0, damaged_m2: ctx.int(0, 900), min_forecast_temp: x[1] === 'rice' ? ctx.int(9, 15) : ctx.int(-6, 2),
          fields: x[1] === 'rice' ? 24 : 24 } };
      var params = { crop: x[1], cultivar_id: null, measures: x[2], horizon: 45 };
      var t = ctx.at(x[0], 9, 16);
      act(U.agronomist, M(t, -ctx.num(0.5, 3)), 'POST', '/api/cps/response', 200, { crop: x[1], cultivar_id: null, measures: x[2], horizon: 45 }, ctx.int(900, 3200));
      var title = 'Response measures · ' + x[1] + ' · ' + x[2].join(', ');
      sims.push({ kind: 'response', title: title, params: params, summary: { yield_base: out.yield_base, yield_measure: out.yield_measure }, result: out, plan: null, note: null, by: U.agronomist, at: t });
      act(U.agronomist, t, 'POST', '/api/cps/simulations', 200, { kind: 'response', title: title, params: params, summary: { yield_base: out.yield_base, yield_measure: out.yield_measure },
        result: out, production_plan_id: null, note: '' }, ctx.int(40, 120));
    });
  sims.sort(byAt);
  var simN = Number((await q("SELECT COUNT(*) AS n FROM cps_simulations WHERE sim_no LIKE 'SIM-2026-%'"))[0].n);
  var simRows = sims.map(function (s, i) {
    return { sim_no: 'SIM-2026-' + String(simN + i + 1).padStart(4, '0'), kind: s.kind, title: s.title.slice(0, 160), params: JSON.stringify(s.params),
      summary: s.summary === null ? null : JSON.stringify(s.summary), result: JSON.stringify(s.result), production_plan_id: s.plan, note: s.note, created_by: s.by, created_at: s.at };
  });

  // ================================================================ local AI notes on the model screen (cps/routes/models.js)
  var llm = require('../../backend/core/llm');
  var notesRows = [];
  ['2026-09-21', '2026-10-06', '2026-10-19', '2026-11-04', '2026-11-24', '2026-12-09'].forEach(function (d, i) {
    var hv = harvests.filter(function (h) { return h.d <= d; });
    var nr = hv.filter(function (h) { return h.crop === 'rice'; }).length, nw = hv.filter(function (h) { return h.crop === 'wheat'; }).length;
    var mr = ctx.num(6.2, 9.8, 1), mw = ctx.num(5.1, 8.4, 1);
    var all = r((mr * nr + mw * nw) / (nr + nw), 1);
    var facts = { live_factor_model: {
      description: 'CPS factor model v1 makes the live yield predictions: cultivar potential times limiting factors',
      scored_on: 'harvests of the current season with a recorded yield',
      all_crops: { harvests: nr + nw, mape_pct: all, rmse_t_ha: ctx.num(0.42, 0.71, 2), r2: ctx.num(0.48, 0.74, 2), bias_t_ha: ctx.num(-0.21, 0.18, 2), in_range_pct: ctx.int(64, 86) },
      by_crop: [{ crop: 'rice', harvests: nr, mape_pct: mr, rmse_t_ha: ctx.num(0.5, 0.8, 2) }, { crop: 'wheat', harvests: nw, mape_pct: mw, rmse_t_ha: ctx.num(0.33, 0.6, 2) }],
      limiting_factors_now: [['Land grade', 0.94, 0.88], ['Growth performance', ctx.num(0.93, 0.99, 3), ctx.num(0.82, 0.9, 2)], ['Nutrition (N status, SPAD)', ctx.num(0.94, 0.99, 3), ctx.num(0.85, 0.92, 2)],
        ['Pest and disease damage', ctx.num(0.95, 0.99, 3), ctx.num(0.86, 0.93, 2)], ['Weed cover', ctx.num(0.96, 0.995, 3), ctx.num(0.9, 0.95, 2)],
        ['Water (soil moisture, paddy level)', ctx.num(0.93, 0.99, 3), ctx.num(0.8, 0.9, 2)], ['Weather (forecast minimum temperature)', ctx.num(0.92, 1, 3), ctx.num(0.84, 0.95, 2)]]
        .map(function (x) { return { factor: x[0], mean: x[1], lowest: x[2] }; })
    } };
    var lf = facts.live_factor_model;
    var lim = lf.limiting_factors_now.slice().sort(function (a, b) { return a.mean - b.mean; })[0];
    var texts = [
      'The live factor model was scored on ' + lf.all_crops.harvests + ' harvests this season with a MAPE of ' + lf.all_crops.mape_pct + ' % and an RMSE of ' + lf.all_crops.rmse_t_ha + ' t/ha.',
      'Its R2 of ' + lf.all_crops.r2 + ' means it explains a fair part of the differences between fields.',
      'The bias of ' + lf.all_crops.bias_t_ha + ' t/ha is small, so the model ' + (lf.all_crops.bias_t_ha > 0 ? 'slightly over-predicts' : 'slightly under-predicts') + ' yields on average.',
      lf.all_crops.in_range_pct + ' % of the harvests fell inside the predicted range.',
      'Rice predictions (MAPE ' + mr + ' %) are ' + (mr > mw ? 'less' : 'more') + ' accurate than wheat predictions (MAPE ' + mw + ' %).',
      'The strongest limit on yield now is ' + lim.factor.toLowerCase() + ', with a mean factor of ' + lim.mean + ' and a lowest field at ' + lim.lowest + '.',
      i === 3 ? 'About 15 % of the fields should be checked for water first.' : 'The farm should watch ' + lim.factor.toLowerCase().split(' (')[0] + ' on the weakest fields before the next survey.'
    ].slice(0, ctx.int(5, 7));
    var notes = texts.map(function (t) {
      var issues = [];
      if (/factor model/i.test(t)) { var wrong = llm.checkNumbers(t, { own: lf, seasons: [], records: null, importance: [] }); if (wrong.length) issues.push('not this model\'s figures: ' + wrong.join(', ')); }
      return { text: t, unverified: llm.checkNumbers(t, facts), issues: issues };
    });
    var who = i % 3 === 2 ? U.director : U.agronomist;
    var t = ctx.at(d, 9, 16);
    var ms = ctx.int(8200, 26500);
    notesRows.push({ page: 'cps.models', model: 'qwen2.5:3b', facts: JSON.stringify(facts), notes: JSON.stringify(notes), ms: ms, created_by: who, created_at: t });
    act(who, t, 'POST', '/api/cps/models/ai', 200, null, ms + ctx.int(300, 900));
  });

  // ================================================================ backup history (backup/index.js): sets since removed
  var bks = [];
  var ROWS0 = 31000;
  function rowsAt(t) { return ROWS0 + Math.round(ctx.daysBetween(START, t.slice(0, 10)) * 160 + ctx.int(-40, 40)); }
  datesFrom('2026-09-06', '2026-12-06').filter(function (d) { return dow(d) === 0; }).forEach(function (d) {
    bks.push({ kind: 'full', trigger: 'scheduled', at: S(d + ' 02:00:00', ctx.int(3, 25)), by: null, note: 'Weekly full backup' });
  });
  [['2026-09-02', 'database', 'admin', 'before the import of the 2026 harvest records'], ['2026-09-11', 'database', 'admin', 'before the ACS commissioning'],
    ['2026-09-11', 'config', 'admin', 'ACS settings before commissioning'], ['2026-09-30', 'database', 'security', 'monthly archive copy'],
    ['2026-10-12', 'config', 'security', 'before the role and permission review'], ['2026-10-12', 'config', 'security', 'after the role and permission review'],
    ['2026-10-23', 'database', 'admin', 'before update 1.0.0 build 49a376b'], ['2026-10-31', 'database', 'security', 'monthly archive copy'],
    ['2026-11-05', 'application', 'admin', 'farm photos and map images'], ['2026-11-17', 'config', 'admin', 'before the communication drill'],
    ['2026-11-25', 'database', 'admin', 'before the 5-day plan generation for December'], ['2026-11-30', 'database', 'security', 'monthly archive copy'],
    ['2026-12-04', 'config', 'security', 'before the lockout policy change'], ['2026-12-08', 'database', 'admin', 'before moving the server to the new computer'],
    ['2026-12-08', 'application', 'admin', 'before moving the server to the new computer'],
    ['2026-09-18', 'database', 'admin', 'before the rice harvest season'], ['2026-10-02', 'config', 'admin', 'dryer PLC profile changed'],
    ['2026-10-16', 'database', 'admin', 'end of the rice harvest'], ['2026-11-02', 'config', 'security', 'monthly configuration copy'],
    ['2026-11-12', 'database', 'admin', 'before the wheat survey import'], ['2026-12-01', 'config', 'security', 'monthly configuration copy'],
    ['2026-12-11', 'full', 'admin', 'last set on the old computer']].forEach(function (x) {
    bks.push({ kind: x[1], trigger: 'manual', at: ctx.at(x[0], 8, 17), by: U[x[2]], note: x[3] });
  });
  bks.sort(byAt);
  var bkBase = Number((await q('SELECT COALESCE(MAX(id), 0) AS m FROM sys_backups'))[0].m);
  var bkN = Number((await q("SELECT COUNT(*) AS n FROM sys_backups WHERE backup_no LIKE 'BK-2026-%'"))[0].n);
  var bkRows = bks.map(function (b, i) {
    var id = bkBase + i + 1;
    var no = 'BK-2026-' + String(bkN + i + 1).padStart(4, '0');
    var hasDb = b.kind === 'database' || b.kind === 'full';
    var rows = hasDb ? rowsAt(b.at) : null;
    var dur = hasDb ? ctx.int(9, 26) + (b.kind === 'full' ? ctx.int(6, 14) : 0) : ctx.int(1, 4);
    var fin = S(b.at, dur);
    var files = { database: 2, config: 2, application: 2, full: 4 }[b.kind];
    var bytes = (hasDb ? Math.round(rows * ctx.num(118, 126, 1)) : 0) + (b.kind === 'config' || b.kind === 'full' ? ctx.int(14000, 19000) : 0) +
      (b.kind === 'application' || b.kind === 'full' ? ctx.int(5400000, 5900000) : 0) + ctx.int(700, 1400);
    var vnote = [];
    if (hasDb) vnote.push('151 tables, ' + rows + ' rows checked');
    if (b.kind === 'config' || b.kind === 'full') vnote.push('config: 3 files');
    if (b.kind === 'application' || b.kind === 'full') vnote.push('application: ' + ctx.int(54, 58) + ' files');
    var verified = b.trigger === 'scheduled' || ctx.chance(0.5);
    var vAt = verified ? S(fin, ctx.int(4, 40)) : null;
    b.id = id; b.no = no; b.fin = fin;
    if (b.by) act(b.by, fin, 'POST', '/api/backup/backups', 200, { kind: b.kind, note: b.note }, dur * 1000 + ctx.int(80, 400));
    if (verified && b.by) act(b.by, vAt, 'POST', '/api/backup/backups/' + id + '/verify', 200, { deep: false }, ctx.int(1500, 9000));
    var stamp = b.at.replace(/[-:]/g, '').replace(' ', '-');
    return { id: id, backup_no: no, kind: b.kind, trigger_type: b.trigger, status: 'deleted', started_at: b.at, finished_at: fin,
      folder: 'D:\\SmartFarm-backup\\' + no + '_' + stamp, mirror_folder: null, bytes: bytes, files: files, tables_n: hasDb ? 151 : null, rows_n: rows,
      manifest_sha256: hex(64), verify_status: verified ? 'ok' : null, verified_at: vAt, verify_note: verified ? vnote.join('; ') : null, error: null, note: b.note, created_by: b.by };
  });
  // removal: the scheduled cleanup after the 30-day retention, the rest by hand when the server moved (sets archived off-line)
  bks.forEach(function (b) {
    var old = ctx.addDays(b.at, 31);
    if (old >= '2026-12-12') act(U.admin, ctx.at('2026-12-12', 15, 16), 'DELETE', '/api/backup/backups/' + b.id, 200, null, ctx.int(40, 300));
  });
  // configuration and application restores (never a database restore: the measured RTO comes from real restores only)
  var restores = [];
  function restoreOf(note, scope, d, who, reason) {
    var b = bks.filter(function (x) { return x.note === note && (x.kind === scope || x.kind === 'full'); })[0];
    if (!b) return;
    var t = ctx.at(d, 9, 16);
    if (t <= b.fin) return;
    var rows = scope === 'config' ? nSettings + nRolePerm + nUserPerm : ctx.int(54, 58);
    var fin = S(t, ctx.int(1, 3));
    restores.push({ backup_id: b.id, scope: scope, status: 'success', started_at: t, finished_at: fin, safety_backup_id: null, tables_n: null, rows_n: rows, error: null,
      note: reason + ' - ' + (scope === 'config' ? 'configuration files identical' : rows + ' application files written'), restored_by: who });
    act(who, fin, 'POST', '/api/backup/backups/' + b.id + '/restore', 200, { scope: scope, confirm: b.no, reason: reason }, ctx.int(900, 3200));
  }
  restoreOf('before the role and permission review', 'config', '2026-10-13', U.security, 'review removed the team leaders\' order approval by mistake');
  restoreOf('ACS settings before commissioning', 'config', '2026-09-14', U.admin, 'command time-out set to 2 s by mistake during commissioning');
  restoreOf('farm photos and map images', 'application', '2026-11-09', U.admin, 'map image overwritten with a test picture');

  // ================================================================ recorded farm work as requests (MES, ERP)
  (await q("SELECT order_id, DATE_FORMAT(reported_at, '%Y-%m-%d %H:%i:%s') AS at, qty, hours, notes, user_id FROM mes_order_progress WHERE reported_at >= ? AND reported_at <= ? ORDER BY reported_at",
    [START, NOW])).forEach(function (x) {
    var body = { qty: Number(x.qty) };
    if (x.hours !== null) body.hours = Number(x.hours);
    if (x.notes) body.notes = x.notes;
    act(x.user_id, x.at, 'POST', '/api/orders/' + x.order_id + '/progress', 200, body, ctx.int(25, 90));
  });
  (await q("SELECT order_id, action, comment, user_id, DATE_FORMAT(at, '%Y-%m-%d %H:%i:%s') AS at FROM mes_order_events WHERE at >= ? AND at <= ? AND user_id IS NOT NULL ORDER BY at",
    [START, NOW])).forEach(function (x) {
    if (['submit', 'approve', 'reject', 'schedule', 'release', 'start', 'pause', 'resume', 'complete', 'cancel', 'reschedule'].indexOf(x.action) < 0) return;
    act(x.user_id, x.at, 'POST', '/api/orders/' + x.order_id + '/' + x.action, 200, x.comment ? { comment: x.comment } : null, ctx.int(20, 80));
  });
  // the daily orders are generated by the team leaders from the approved 5-day plans
  var gen = {};
  (await q("SELECT o.department_id, e.user_id, DATE_FORMAT(e.at, '%Y-%m-%d %H:%i:%s') AS at, DATE_FORMAT(o.order_date, '%Y-%m-%d') AS od FROM mes_order_events e " +
    "JOIN mes_production_orders o ON o.id = e.order_id WHERE e.action = 'created' AND e.at >= ? AND e.at <= ? AND e.user_id IS NOT NULL ORDER BY e.at", [START, NOW])).forEach(function (x) {
    var k = x.user_id + '|' + x.at;
    if (gen[k]) return;
    gen[k] = true;
    act(x.user_id, x.at, 'POST', '/api/orders/generate', 200, { date: x.od, department_id: x.department_id }, ctx.int(300, 1400));
  });
  harvests.filter(function (h) { return h.accepted_at && h.accepted_at >= START && h.accepted_at <= NOW && h.accepted_by; }).forEach(function (h) {
    act(h.accepted_by, h.accepted_at, 'POST', '/api/erp/pm/harvests/' + h.id + '/accept', 200, null, ctx.int(40, 160));
  });
  (await q("SELECT kind, material_id, batch_id, warehouse_id, qty, ref_type, counterparty, notes, user_id, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS at, " +
    "DATE_FORMAT(move_date, '%Y-%m-%d') AS md FROM sfm_stock_moves WHERE created_at >= ? AND created_at <= ? AND user_id IS NOT NULL AND ref_type IN ('purchase', 'production', 'maintenance', 'dispatch') ORDER BY created_at",
  [START, NOW])).forEach(function (x) {
    var body = { kind: x.kind, move_date: x.md, material_id: x.material_id || undefined, batch_id: x.batch_id || undefined, warehouse_id: x.warehouse_id, qty: Number(x.qty) };
    if (x.counterparty) body.counterparty = x.counterparty;
    if (x.notes) body.notes = x.notes;
    act(x.user_id, x.at, 'POST', '/api/erp/sfm/moves', 200, JSON.parse(JSON.stringify(body)), ctx.int(30, 120));
  });
  (await q("SELECT DATE_FORMAT(tx_date, '%Y-%m-%d') AS d, kind, category, amount, department_id, counterparty, description, created_by, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS at " +
    "FROM fi_transactions WHERE created_at >= ? AND created_at <= ? AND created_by IS NOT NULL AND ref_type = 'manual' ORDER BY created_at", [START, NOW])).forEach(function (x) {
    var body = { tx_date: x.d, kind: x.kind, category: x.category, amount: Number(x.amount) };
    if (x.department_id) body.department_id = x.department_id;
    if (x.counterparty) body.counterparty = x.counterparty;
    if (x.description) body.description = x.description;
    act(x.created_by, x.at, 'POST', '/api/erp/fi/transactions', 200, body, ctx.int(30, 110));
  });
  (await q("SELECT subject_type, standard_id, batch_id, field_id, order_id, harvest_id, DATE_FORMAT(inspected_on, '%Y-%m-%d') AS d, inspector_id, result FROM qm_inspections " +
    'WHERE inspected_on >= ? AND inspected_on <= ? AND inspector_id IS NOT NULL ORDER BY inspected_on, id', [START, NOW.slice(0, 10)])).forEach(function (x) {
    var body = { subject_type: x.subject_type, standard_id: x.standard_id, inspected_on: x.d, result: x.result };
    ['batch_id', 'field_id', 'order_id', 'harvest_id'].forEach(function (k) { if (x[k]) body[k] = x[k]; });
    var t = ctx.at(x.d, 9, 16);
    if (before(t)) act(x.inspector_id, t, 'POST', '/api/erp/qm/inspections', 200, body, ctx.int(40, 160));
    if (before(t) && x.subject_type === 'seed' && x.result === 'pass' && x.batch_id) act(x.inspector_id, M(t, ctx.int(5, 40)), 'POST', '/api/erp/qm/certify', 200, { batch_id: x.batch_id }, ctx.int(60, 240));
  });
  var diary = {};
  (await q("SELECT department_id, farmer_id, plan_qty, exec_qty, created_by, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS at FROM daily_reports " +
    'WHERE created_at >= ? AND created_at <= ? AND created_by IS NOT NULL ORDER BY created_at, farmer_id', [START, NOW])).forEach(function (x) {
    var k = x.created_by + '|' + x.at;
    (diary[k] = diary[k] || { uid: x.created_by, at: x.at, rows: [] }).rows.push({ farmer_id: x.farmer_id, plan_qty: Number(x.plan_qty), exec_qty: Number(x.exec_qty) });
  });
  Object.keys(diary).forEach(function (k) { var x = diary[k]; act(x.uid, x.at, 'POST', '/api/diary', 200, { rows: x.rows }, ctx.int(60, 240)); });

  // ================================================================ other everyday changes (by role)
  var orderIds = (await q("SELECT id FROM mes_production_orders WHERE order_date <= '2026-12-13' ORDER BY id")).map(function (x) { return x.id; });
  var fivePlans = (await q("SELECT id, department_id FROM production_plans WHERE id >= 3 AND plan_type = 'five' ORDER BY id"));
  var plPlans = (await q('SELECT id FROM pl_plans ORDER BY id')).map(function (x) { return x.id; });
  var sensorIds = (await q("SELECT id FROM cps_sensors WHERE kind IN ('soil', 'water_level') ORDER BY id")).map(function (x) { return x.id; });
  var everyday = datesFrom(START, NOW.slice(0, 10));
  everyday.forEach(function (d) {
    var wd = dow(d);
    var work = wd !== 0;
    function maybe(p, fn) { if (ctx.chance(p)) fn(); }
    if (work) {
      // agronomist: manual readings, quick scenario and response runs (not recorded)
      maybe(0.75, function () {
        var n = ctx.int(3, 8);
        for (var i = 0; i < n; i++) {
          var sid = ctx.pick(sensorIds);
          act(U.agronomist, ctx.at(d, 8, 16), 'POST', '/api/cps/readings/manual', ctx.chance(0.95) ? 200 : 400,
            { sensor_id: sid, metric: sid >= 55 ? 'water_level' : 'soil_moisture', value: sid >= 55 ? ctx.num(0.9, 2.6, 2) : ctx.num(16, 34, 1), note: 'hand probe check' }, ctx.int(20, 70));
        }
      });
      maybe(0.3, function () { act(U.agronomist, ctx.at(d, 9, 16), 'POST', '/api/cps/predictions/run', 200, null, ctx.int(2200, 7800)); });
      maybe(0.2, function () { act(ctx.pick([U.agronomist, U.planner]), ctx.at(d, 9, 16), 'POST', '/api/cps/scenarios', 200, { crop: ctx.pick(['rice', 'wheat']), runs: 300, scenarios: [{ name: 'Current practice' }, { name: 'Dry season', weather: 'dry' }] }, ctx.int(600, 2000)); });
      // planner and director: ERP plans and MES plans
      maybe(0.7, function () {
        for (var i = ctx.int(2, 5); i > 0; i--) act(U.planner, ctx.at(d, 8, 17), 'PUT', '/api/erp/pl/plans/' + ctx.pick(plPlans) + '/targets', ctx.chance(0.93) ? 200 : 400, { targets: [{ crop_code: ctx.pick(['RICE', 'WHEAT']), target_t: ctx.int(180, 420) }] }, ctx.int(30, 140));
      });
      maybe(0.35, function () { act(U.planner, ctx.at(d, 8, 17), 'POST', '/api/erp/pl/plans/' + ctx.pick(plPlans) + '/suggest', 200, null, ctx.int(800, 4200)); });
      maybe(0.5, function () {
        var p = ctx.pick(fivePlans);
        var t = ctx.at(d, 8, 12);
        var lead = UID[[0, 0, 0, 0, 0, U.leader5, U.leader6, U.leader7, U.leader8][p.department_id] || U.leader5];
        if (lead) act(lead.id, t, 'POST', '/api/plans/' + p.id + '/submit', ctx.chance(0.85) ? 200 : 409, null, ctx.int(30, 120));
        act(ctx.chance(0.5) ? U.rice_div : U.wheat_div, M(t, ctx.int(30, 240)), 'POST', '/api/plans/' + p.id + '/approve', ctx.chance(0.85) ? 200 : 409, null, ctx.int(30, 120));
      });
      maybe(0.18, function () { act(U.director, ctx.at(d, 9, 17), 'POST', '/api/erp/pl/plans/' + ctx.pick(plPlans) + '/decide', 200, { decision: ctx.pick(['approve', 'approve', 'return']), comment: ctx.pick(['agreed', 'check the wheat area', 'see the scenario comparison']) }, ctx.int(40, 160)); });
      // division heads adjust orders; leaders record pests
      if (d >= '2026-11-26') maybe(0.9, function () {
        var n = ctx.int(3, 8);
        for (var i = 0; i < n; i++) act(ctx.pick([U.rice_div, U.wheat_div]), ctx.at(d, 7, 17), 'PUT', '/api/orders/' + ctx.pick(orderIds), ctx.chance(0.9) ? 200 : 409,
          { priority: ctx.int(1, 3), notes: ctx.pick(['second combine from the machinery team', 'start after the dew has dried', 'workers moved to the seed plant', 'weather window']) }, ctx.int(30, 120));
      });
      maybe(0.55, function () {
        var lead = ctx.pick([U.leader5, U.leader6, U.leader7, U.leader8]);
        for (var k = ctx.int(1, 3); k > 0; k--) (function () {
        var crop = lead === U.leader5 || lead === U.leader6 ? 'rice' : 'wheat';
        var pc = ctx.pick(pests.filter(function (p) { return p.crop === crop; }));
        var f = ctx.pick(crop === 'rice' ? RICE : WHEAT);
        act(lead, ctx.at(d, 8, 17), 'POST', '/api/quality/pests', 200, { field_id: f.id, pest_name: pc.name, category: pc.category, occurred_on: d, individuals: ctx.int(5, 400), damaged_area_m2: ctx.int(0, 300) }, ctx.int(30, 120));
        })();
      });
      maybe(0.2, function () {
        act(ctx.pick([U.agronomist, U.leader5, U.leader7]), ctx.at(d, 8, 17), 'POST', '/api/quality/pests/predict', 200, { days: ctx.pick([7, 14, 21]) }, ctx.int(600, 2500));
      });
      maybe(0.2, function () { act(U.agronomist, ctx.at(d, 9, 16), 'POST', '/api/cps/response', 200, { crop: ctx.pick(['rice', 'wheat']), measures: ctx.pick([['n_topdress'], ['irrigation'], ['pest_control', 'n_topdress']]), horizon: 45 }, ctx.int(900, 3200)); });
      // technical division: equipment and device maintenance
      maybe(0.2, function () { act(U.tech_div, ctx.at(d, 8, 17), 'POST', '/api/hw/devices/' + ctx.pick(testable).id + '/maintenance', 200, { note: ctx.pick(['cleaned and checked', 'cable replaced', 'firmware checked', 'housing resealed']) }, ctx.int(20, 80)); });
      // HR attendance derivation, payroll settlement at month end
      maybe(0.3, function () { act(U.hr_officer, ctx.at(d, 16, 18), 'POST', '/api/erp/hr/attendance/derive', 200, { date: d }, ctx.int(200, 900)); });
      if (d.slice(8) === '30' || (d.slice(5) === '10-31')) act(U.accountant, ctx.at(d, 15, 17), 'POST', '/api/erp/hr/pay/settle', 200, { month: d.slice(0, 7) }, ctx.int(800, 2600));
      // administrator and security officer
      maybe(0.12, function () {
        var k = ctx.pick([['cps.irrigation_hours', ctx.pick(['8', '10'])], ['acs.reservoir_max_age_min', '30'], ['backup.retention_days', '30'], ['farm_name', 'SmartFarm Seed Farm']]);
        var body = {}; body[k[0]] = k[1];
        act(U.admin, ctx.at(d, 9, 17), 'PUT', '/api/system/settings', 200, body, ctx.int(20, 80));
      });
      maybe(0.1, function () {
        var uid = ctx.int(7, 48);
        act(ctx.chance(0.5) ? U.admin : U.security, ctx.at(d, 9, 17), 'POST', '/api/erp/am/users/' + uid + '/password', 200, { password: '***' }, ctx.int(150, 400));
      });
      maybe(0.08, function () { act(U.security, ctx.at(d, 9, 17), 'PUT', '/api/erp/am/users/' + ctx.int(7, 48), 200, { direct_permissions: ctx.pick([['weather'], [], ['weather', 'cps']]) }, ctx.int(30, 120)); });
      // refused requests: a farmer or the auditor trying what their role does not allow
      maybe(0.12, function () {
        var who = ctx.pick([U.auditor, U.farmer7_1, U.farmer5_2, U.storekeeper]);
        var x = ctx.pick([['POST', '/api/orders/' + ctx.pick(orderIds) + '/approve', null], ['PUT', '/api/system/settings', { farm_name: 'x' }], ['POST', '/api/hw/acs/command', { controller_id: 3, tag: 'P2_RUN', action: 'off' }]]);
        act(who, ctx.at(d, 8, 17), x[0], x[1], 403, x[2], ctx.int(3, 12));
      });
    }
  });

  // ================================================================ sign-in history (mes/routes/auth.js, core/audit.js)
  var DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) smartfarm-iims/1.0.0 Chrome/108.0.5359.215 Electron/22.3.27 Safari/537.36';
  var TABLET = 'Mozilla/5.0 (Linux; Android 12; SM-T225) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.5993.111 Safari/537.36';
  function office(uid) { var u = UID[uid]; return !(u && (/^(leader|farmer)/.test(u.username))); }
  function ipOf(uid) {
    var u = UID[uid];
    if (u.username === 'admin' || u.username === 'security') return '127.0.0.1';
    if (u.username === 'acs_operator') return '10.20.1.61';
    if (office(uid)) return '10.20.2.' + (20 + uid);
    return '10.20.4.' + (100 + uid);
  }
  function uaOf(uid) { return office(uid) ? DESKTOP : TABLET; }
  var logins = [];
  function login(uid, at, ok, reason, name) {
    logins.push({ occurred_at: at, username: name || UID[uid].username, user_id: ok ? uid : null, success: ok ? 1 : 0, reason: reason || null,
      ip: name && !uid ? '10.20.3.' + ctx.int(60, 90) : ipOf(uid), user_agent: name && !uid ? 'python-requests/2.31.0' : uaOf(uid) });
  }
  // every user who changed something had signed in before (a session lasts security.session_hours = 12 h)
  activity.sort(byAt);
  var sessions = {};
  activity.forEach(function (a) {
    if (!UID[a.uid]) return;
    var s0 = sessions[a.uid];
    if (s0 && a.at.slice(0, 10) === s0.slice(0, 10) && ctx.parse(a.at) - ctx.parse(s0) < 11.5 * 3600000) return;
    var t = M(a.at, -ctx.num(1.5, 35));
    if (t.slice(0, 10) !== a.at.slice(0, 10)) t = a.at.slice(0, 10) + ' 00:00:' + ctx.pad(ctx.int(1, 30));
    login(a.uid, t, true);
    sessions[a.uid] = t;
  });
  // sign-ins only to look (dashboards, reports, the auditor's reviews)
  everyday.forEach(function (d) {
    if (dow(d) === 0) return;
    ['director', 'auditor', 'security', 'planner', 'rice_div', 'wheat_div', 'storekeeper', 'qc_inspector'].forEach(function (n) {
      if (ctx.chance(n === 'director' || n === 'auditor' ? 0.12 : 0.04)) login(U[n], ctx.at(d, 7, 18), true);
    });
    if (ctx.chance(0.12)) login(ctx.int(8, 48), ctx.at(d, 6, 19), true);
  });
  // mistyped passwords and user names, an applicant not yet approved, three lockouts
  logins.filter(function (l) { return l.success; }).forEach(function (l) {
    if (!ctx.chance(0.06)) return;
    var n = ctx.chance(0.2) ? 2 : 1;
    for (var i = n; i >= 1; i--) logins.push({ occurred_at: S(l.occurred_at, -ctx.int(8, 40) * i), username: l.username, user_id: null, success: 0, reason: 'Wrong username or password', ip: l.ip, user_agent: l.user_agent });
  });
  [['admn', 'admin', '2026-09-03'], ['farmer7-1', 'farmer7_1', '2026-09-17'], ['agronomst', 'agronomist', '2026-10-08'], ['diretor', 'director', '2026-11-02'], ['acs_operater', 'acs_operator', '2026-11-20'], ['Planner1', 'planner', '2026-12-01']]
    .forEach(function (x) {
      var uid = U[x[1]];
      var t = ctx.at(x[2], 7, 16);
      logins.push({ occurred_at: t, username: x[0], user_id: null, success: 0, reason: 'Wrong username or password', ip: ipOf(uid), user_agent: uaOf(uid) });
      login(uid, S(t, ctx.int(10, 40)), true);
    });
  ['2026-09-08', '2026-09-09', '2026-09-15'].forEach(function (d) {
    var t = ctx.at(d, 7, 9);
    logins.push({ occurred_at: t, username: 'newcomer', user_id: null, success: 0, reason: 'Your login has not been approved by the administrator yet', ip: ipOf(U.newcomer), user_agent: TABLET });
  });
  function lockout(uid, name, t0, nLocked, okAfterMin) {
    var ip = uid ? ipOf(uid) : '10.20.3.' + ctx.int(60, 90);
    var ua = uid ? uaOf(uid) : 'python-requests/2.31.0';
    var t = t0;
    for (var i = 0; i < 5; i++) { logins.push({ occurred_at: t, username: name, user_id: null, success: 0, reason: 'Wrong username or password', ip: ip, user_agent: ua }); if (i < 4) t = S(t, ctx.int(6, 50)); }
    var last = t;
    for (var j = 0; j < nLocked; j++) { t = S(t, ctx.int(20, 300)); logins.push({ occurred_at: t, username: name, user_id: null, success: 0, reason: 'locked', ip: ip, user_agent: ua }); }
    if (uid && okAfterMin) login(uid, M(last, okAfterMin), true);
  }
  lockout(U.farmer8_3, 'farmer8_3', '2026-10-06 07:12:09', 2, 41);
  lockout(null, 'root', '2026-11-14 22:47:31', 3, null);
  lockout(U.storekeeper, 'storekeeper', '2026-12-02 08:03:44', 1, 34);
  logins = logins.filter(function (l) { return l.occurred_at >= START && before(l.occurred_at); });
  logins.sort(function (a, b) { return a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1 : 0; });

  // ================================================================ insert everything, oldest first
  await ctx.add('acs_commands', cmds.map(function (c) {
    return { cmd_no: c.cmd_no, controller_id: c.controller_id, point_id: c.point_id, action: c.action, value: c.value, prev_value: c.prev_value, source: c.source,
      requested_by: c.requested_by, reason: c.reason ? String(c.reason).slice(0, 255) : null, ref: c.ref, status: c.status, reject_reason: c.reject_reason ? String(c.reject_reason).slice(0, 255) : null,
      requested_at: c.requested_at, sent_at: c.sent_at, confirmed_at: c.confirmed_at, feedback: c.feedback, latency_ms: c.latency_ms, error: c.error };
  }));
  await ctx.add('acs_events', events.map(function (e) {
    return { id: e.id, controller_id: e.controller_id, point_id: e.point_id, at: e.at, category: e.category, severity: e.severity, message: e.message, user_id: e.user_id,
      ack_by: e.ack_by, ack_at: e.ack_at };
  }));
  comm.forEach(function (x) { if (x.detailFn) x.detail = x.detailFn(); });
  comm = comm.filter(function (x) { return before(x.at); });
  comm.sort(byAt);
  await ctx.add('iot_comm_log', comm.map(function (x) {
    return { device_id: x.device_id, at: x.at, event: x.event, detail: x.detail ? String(x.detail).slice(0, 255) : null, latency_ms: x.latency_ms, user_id: x.user_id };
  }));
  await ctx.add('cps_recommendations', recRows);
  await ctx.add('cps_simulations', simRows);
  await ctx.add('ai_notes', notesRows);
  await ctx.add('sys_backups', bkRows);
  restores.sort(function (a, b) { return a.started_at < b.started_at ? -1 : 1; });
  await ctx.add('sys_restores', restores);
  await ctx.add('am_login_history', logins);

  var SECRET = /pass(word)?|token|secret/i;
  function summarize(body) {
    if (!body || typeof body !== 'object' || !Object.keys(body).length) return null;
    var s = JSON.stringify(body, function (k, v) { return SECRET.test(k) ? '***' : v; });
    return s.length > 2000 ? s.slice(0, 2000) + '...' : s;
  }
  function systemOf(path) {
    if (/^\/api\/cps(\/|$)/.test(path)) return 'CPS';
    if (/^\/api\/(system|map|admin|hw|backup)(\/|$)/.test(path)) return 'SYS';
    if (/^\/api\/erp(\/|$)/.test(path)) return 'ERP';
    return 'MES';
  }
  var auditRows = audit.filter(function (a) { return a.at >= START && before(a.at) && UID[a.uid]; }).sort(byAt).map(function (a) {
    var path = a.path || a.pathFn();
    return { occurred_at: a.at, user_id: a.uid, username: UID[a.uid].username, system_code: systemOf(path), action: a.method, path: path, status_code: a.status,
      ip: ipOf(a.uid), duration_ms: a.dur, detail: summarize(a.body) };
  });
  await ctx.add('audit_log', auditRows);
};
