// Automatic control systems (SRS 6.5, 12.3). Control safety:
//   authorised command execution  routes check acs_control / acs_admin; programs and schedules run as the system
//   command validation            writable output, value within the point's range, controller reachable
//   E-stop                        latches per controller (or all); every output goes to its safe value; only a reset
//                                 with a reason (acs_admin) releases it, and outputs stay safe until commanded again
//   manual override               a controller or point under local manual override refuses remote commands
//   automatic mode                an output driven by an enabled program in automatic mode is not operated by hand
//   interlocks                    reservoir_min (dry-running protection), requires:<tag>, not_with:<tag>:<value>,
//                                 pump in fault, device in maintenance; stopping an output first stops what depends on it
//   device feedback               a command is confirmed only by the value read back; no answer within
//                                 acs.command_timeout_s -> timeout, logged as a communication failure
//   fail-safe                     a controller that loses the server drops to its own safe state (simulated here)
//   command history               every command, rejected ones included, is kept in acs_commands with its reason
// The CPS never calls this module: recommendations are advice for people (SRS 5.7).
// Controllers of the hardware simulator (simulated = 1) are answered in process: sim_profile normal, flaky (every
// third command gets no answer) or offline. Real controllers are written through drivers.writePoint (Modbus TCP).
var db = require('../core/db');
var settings = require('../core/settings');
var realtime = require('../realtime');
var drivers = require('./drivers');
var devlog = require('./devices');
var maintenance = require('../core/maintenance');

var LOOP_MS = 15000;
var state = { running: false, timer: null, ticks: 0, last_tick: null, paused: false };
var cache = { controllers: {}, points: {}, byTag: {} }; // points by id; byTag[controllerId][tag]
var locks = {};
// Every change of a controller or point row goes through write(). load() keeps a snapshot only when no such write was running
// or finished while it read, so a reload by the control loop never puts back a value that a command has just changed.
var writes = { inflight: 0, done: 0 };
async function write(sql, params) {
  writes.inflight++;
  try { return await db.query(sql, params); } finally { writes.inflight--; writes.done++; }
}
var flakyCount = {};
var seq = { day: null, n: 0 };

var fmt = devlog.fmt;
function now() { return fmt(new Date()); }
function n(v) { return v === null || v === undefined || v === '' ? null : Number(v); }

class Refusal extends Error {
  constructor(msg, kind) { super(msg); this.kind = kind || 'validation'; }
}

// Reads controllers and points into the cache. The cached objects are updated in place (not replaced), so a command that holds
// a point while it waits for the device's feedback changes the same object the cache holds.
async function load() {
  var cs, ps;
  for (var attempt = 0; attempt < 40; attempt++) {
    var before = writes.done;
    var idle = writes.inflight === 0;
    cs = await db.query('SELECT * FROM acs_controllers ORDER BY id');
    ps = db.num(await db.query('SELECT * FROM acs_points ORDER BY controller_id, sort, id'), ['min_value', 'max_value', 'safe_value', 'value', 'feedback']);
    if (idle && writes.inflight === 0 && writes.done === before) break;
    await new Promise(function (r) { setTimeout(r, 25); });
  }
  var controllers = {}, points = {}, byTag = {};
  cs.forEach(function (row) {
    var c = Object.assign(cache.controllers[row.id] || {}, row);
    controllers[c.id] = c; byTag[c.id] = {};
  });
  ps.forEach(function (row) {
    var p = Object.assign(cache.points[row.id] || {}, row);
    points[p.id] = p; if (byTag[p.controller_id]) byTag[p.controller_id][p.tag] = p;
  });
  cache.controllers = controllers;
  cache.points = points;
  cache.byTag = byTag;
  return cache;
}

async function event(controllerId, pointId, category, severity, message, userId) {
  await db.query('INSERT INTO acs_events (controller_id, point_id, at, category, severity, message, user_id) VALUES (?, ?, NOW(), ?, ?, ?, ?)',
    [controllerId, pointId || null, category, severity, String(message).slice(0, 255), userId || null]);
  realtime.publish('acs.devices', 'acs-event', { controller_id: controllerId, category: category, severity: severity, message: message });
  if (severity === 'critical' || severity === 'serious') realtime.publish('system.alerts', 'acs', { level: severity === 'critical' ? 'alarm' : 'warning', message: message });
}

// the day's counter is read from the log once: callers that arrive while it is read (two controllers at midnight)
// wait for the same read, so no number is given twice
async function nextNo() {
  var d = new Date();
  var day = fmt(d).slice(0, 10).replace(/-/g, '');
  if (seq.day !== day) {
    if (!seq.seeding || seq.seedDay !== day) {
      seq.seedDay = day;
      seq.seeding = db.one('SELECT cmd_no FROM acs_commands WHERE cmd_no LIKE ? ORDER BY cmd_no DESC LIMIT 1', ['CMD-' + day + '-%']).then(function (r) {
        if (seq.day !== day) { seq.day = day; seq.n = r ? parseInt(r.cmd_no.slice(13), 10) : 0; }
      }, function (e) { seq.seeding = null; throw e; });
    }
    await seq.seeding;
  }
  seq.n++;
  return 'CMD-' + day + '-' + String(seq.n).padStart(5, '0');
}

/** one command at a time per controller */
function serial(controllerId, fn) {
  var prev = locks[controllerId] || Promise.resolve();
  var p = prev.catch(function () {}).then(fn);
  locks[controllerId] = p.catch(function () {});
  return p;
}

function normalise(p, action, value) {
  var a = String(action || 'set').toLowerCase();
  if (p.io === 'DO') {
    if (['start', 'open', 'on'].indexOf(a) >= 0) return 1;
    if (['stop', 'close', 'off'].indexOf(a) >= 0) return 0;
    if (a === 'set') {
      var v = n(value);
      if (v !== 0 && v !== 1) throw new Refusal(p.tag + ' is a digital output: 0 (off) or 1 (on)');
      return v;
    }
  }
  if (p.io === 'AO') {
    if (a === 'open') return p.max_value;
    if (a === 'close') return p.min_value;
    if (a === 'set') {
      var x = n(value);
      if (x === null || !isFinite(x)) throw new Refusal('Give a value for ' + p.tag);
      if ((p.min_value !== null && x < p.min_value) || (p.max_value !== null && x > p.max_value)) {
        throw new Refusal(p.tag + ' accepts ' + p.min_value + ' .. ' + p.max_value + (p.unit ? ' ' + p.unit : '') + ', not ' + x);
      }
      return x;
    }
  }
  throw new Refusal('Action "' + a + '" is not possible on ' + p.tag + ' (' + p.io + ')');
}

// the reservoir level of the last good reading, if it is recent enough (acs.reservoir_max_age_min, default 30): an old
// reading counts as unknown, so a level sensor that stopped reporting does not let pumps start on a level of hours ago
async function reservoirLevel() {
  var age = await settings.num('acs.reservoir_max_age_min', 30);
  var r = await db.one("SELECT r.value FROM cps_readings r JOIN cps_sensors s ON s.id = r.sensor_id WHERE s.sensor_no = 'WL-01' AND r.metric = 'water_level' " +
    "AND r.quality = 'ok' AND r.measured_at >= NOW() - INTERVAL ? MINUTE ORDER BY r.measured_at DESC LIMIT 1", [age]);
  return r ? Number(r.value) : null;
}

/** the checks of SRS 6.5 that do not depend on the transport; throws Refusal */
async function check(c, p, value, source) {
  if (p.io !== 'DO' && p.io !== 'AO') throw new Refusal(p.tag + ' is an input and cannot be written');
  if (source === 'estop' || source === 'failsafe') return;
  if (c.comm_state === 'offline' || c.comm_state === 'unknown') throw new Refusal(c.code + ' is not reachable (communication ' + c.comm_state + ')', 'communication');
  if (c.estop) throw new Refusal(c.code + ' is in emergency stop since ' + c.estop_at + ': reset it first', 'estop');
  if (c.local_override) throw new Refusal(c.code + ' is under manual override at the panel', 'override');
  if (p.override) throw new Refusal(p.tag + ' is under manual override (local hand switch)', 'override');
  if (source === 'operator' && c.mode === 'auto') {
    var prog = await db.one("SELECT code, name FROM acs_programs WHERE controller_id = ? AND output_tag = ? AND enabled = 1 AND direction <> 'guard'", [c.id, p.tag]);
    if (prog) throw new Refusal(p.tag + ' is driven by program ' + prog.code + ' (' + prog.name + ') in automatic mode: switch ' + c.code + ' to manual or disable the program', 'mode');
  }
  if (p.device_id) {
    var d = await db.one('SELECT device_no, status FROM iot_devices WHERE id = ?', [p.device_id]);
    if (d && d.status !== 'active' && value > (p.safe_value || 0)) throw new Refusal(d.device_no + ' is in ' + d.status + ': it cannot be started', 'interlock');
  }
  if (p.pump_id && value > 0) {
    var pump = await db.one('SELECT name, status FROM irrigation_pumps WHERE id = ?', [p.pump_id]);
    if (pump && pump.status === 'fault') throw new Refusal(pump.name + ' is in fault: clear the fault before starting it', 'interlock');
  }
  if (!p.interlock || !(value > 0)) return;
  var il = p.interlock.split(':');
  if (il[0] === 'reservoir_min') {
    var min = await settings.num('acs.reservoir_min_m', 1.0);
    var lvl = await reservoirLevel();
    if (lvl === null) throw new Refusal('Reservoir level unknown (no good reading in the last ' + (await settings.num('acs.reservoir_max_age_min', 30)) + ' min): ' + p.tag + ' is not started without it (dry-running protection)', 'interlock');
    if (lvl < min) throw new Refusal('Reservoir level ' + lvl + ' m is below ' + min + ' m: ' + p.tag + ' would run dry', 'interlock');
  } else if (il[0] === 'requires') {
    var req = cache.byTag[c.id][il[1]];
    if (!req || !(req.value > 0)) throw new Refusal(p.tag + ' needs ' + il[1] + ' running first', 'interlock');
  } else if (il[0] === 'not_with') {
    var other = cache.byTag[c.id][il[1]];
    var lim = Number(il[2] || 0);
    if (other && other.value > lim) throw new Refusal(p.tag + ' is blocked while ' + il[1] + ' is above ' + lim + (other.unit ? ' ' + other.unit : ''), 'interlock');
  }
}

/** transport: the simulator answers in process, a real controller through its driver; resolves to the feedback value */
async function transmit(c, p, value, timeoutMs) {
  if (c.simulated) {
    if (c.sim_profile === 'offline') return new Promise(function () {}); // never answers
    if (c.sim_profile === 'flaky') {
      flakyCount[c.id] = (flakyCount[c.id] || 0) + 1;
      if (flakyCount[c.id] % 3 === 0) return new Promise(function () {});
    }
    return new Promise(function (resolve) { setTimeout(function () { resolve(value); }, 120 + (p.id * 37) % 180); });
  }
  var dev = c.device_id ? await db.one('SELECT * FROM iot_devices WHERE id = ?', [c.device_id]) : null;
  return drivers.writePoint(dev, p, value, timeoutMs);
}

async function apply(p, value, feedback) {
  p.value = value;
  p.feedback = feedback;
  await write('UPDATE acs_points SET value = ?, feedback = ?, updated_at = NOW() WHERE id = ?', [value, feedback, p.id]);
  if (p.pump_id) await db.query("UPDATE irrigation_pumps SET status = ? WHERE id = ? AND status <> 'fault'", [value > 0 ? 'running' : 'stopped', p.pump_id]);
}

/**
 * Executes one command through the safety pipeline. opts: { controller_id, point_id | tag, action, value, source, user_id, reason, ref }
 * Resolves to the acs_commands row; a refusal is stored too (status rejected) and resolves with it.
 */
function command(opts) {
  return serial(opts.controller_id, function () { return run(opts); });
}

async function run(opts) {
  if (!cache.controllers[opts.controller_id]) await load();
  var c = cache.controllers[opts.controller_id];
  if (!c) throw new Refusal('Controller not found', 'not_found');
  var p = opts.point_id ? cache.points[opts.point_id] : cache.byTag[c.id][opts.tag];
  if (!p || p.controller_id !== c.id) throw new Refusal('I/O point not found on ' + c.code, 'not_found');
  var source = opts.source || 'operator';
  var no = await nextNo();
  var base = [no, c.id, p.id, String(opts.action || 'set').slice(0, 10), source, opts.user_id || null, opts.reason ? String(opts.reason).slice(0, 255) : null,
    opts.ref ? String(opts.ref).slice(0, 40) : null];
  var value;
  async function reject(e) {
    var ins = await db.query('INSERT INTO acs_commands (cmd_no, controller_id, point_id, action, value, prev_value, source, requested_by, reason, ref, status, ' +
      "reject_reason, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rejected', ?, NOW())",
    [no, c.id, p.id, base[3], value === undefined ? (isFinite(n(opts.value)) ? n(opts.value) : null) : value, p.value].concat(base.slice(4)).concat([e.message]));
    if (e.kind === 'interlock' && source === 'operator') await event(c.id, p.id, 'interlock', 'warning', 'Command refused by interlock: ' + e.message, opts.user_id);
    var rej = await db.one('SELECT * FROM acs_commands WHERE id = ?', [ins.insertId]);
    rej.refusal = e.kind;
    // the live command log shows refused commands too
    realtime.publish('acs.devices', 'acs-command', { id: rej.id, cmd_no: rej.cmd_no, controller_id: c.id, tag: p.tag, status: 'rejected', refusal: e.kind, source: source });
    return rej;
  }
  try {
    value = normalise(p, opts.action, opts.value);
    if (source !== 'estop' && source !== 'failsafe' && value === p.value && p.feedback === p.value) {
      throw new Refusal(p.tag + ' is already at ' + value + (p.unit ? ' ' + p.unit : ''), 'no_change');
    }
    await check(c, p, value, source);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return reject(e);
  }
  // stopping an output first stops the outputs that depend on it
  var deps = Object.keys(cache.byTag[c.id]).map(function (t) { return cache.byTag[c.id][t]; }).filter(function (q) {
    if (q.id === p.id || !q.interlock || !(q.value > 0)) return false;
    var il = q.interlock.split(':');
    return (il[0] === 'requires' && il[1] === p.tag && !(value > 0)) || (il[0] === 'not_with' && il[1] === p.tag && value > Number(il[2] || 0));
  });
  // a dependent output that did not confirm its stop (refused, no feedback, wrong feedback) may still be running: the
  // command itself is then refused, so a booster never runs dry and a not_with pair is never on together
  var notStopped = [];
  for (var i = 0; i < deps.length; i++) {
    var dr = await run({ controller_id: c.id, point_id: deps[i].id, action: 'set', value: deps[i].io === 'DO' ? 0 : deps[i].safe_value, source: source === 'estop' ? 'estop' : 'interlock',
      user_id: opts.user_id, reason: 'interlock: ' + p.tag + ' -> ' + value });
    if (dr.status !== 'confirmed' && !(dr.status === 'rejected' && dr.refusal === 'no_change')) notStopped.push(deps[i].tag + ' (' + dr.status + ')');
  }
  if (notStopped.length && source !== 'estop' && source !== 'failsafe') {
    return reject(new Refusal(p.tag + ' -> ' + value + ' refused: the dependent output ' + notStopped.join(', ') + ' did not confirm its stop', 'interlock'));
  }
  var timeoutS = await settings.num('acs.command_timeout_s', 5);
  var t0 = Date.now();
  var res = await db.query('INSERT INTO acs_commands (cmd_no, controller_id, point_id, action, value, prev_value, source, requested_by, reason, ref, status, ' +
    "requested_at, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', NOW(), NOW())", [no, c.id, p.id, base[3], value, p.value].concat(base.slice(4)));
  var id = res.insertId;
  var timer;
  try {
    var fb = await Promise.race([transmit(c, p, value, timeoutS * 1000), new Promise(function (resolve, reject) {
      timer = setTimeout(function () { reject(Object.assign(new Error('no feedback within ' + timeoutS + ' s'), { timeout: true })); }, timeoutS * 1000);
    })]);
    clearTimeout(timer);
    // a digital output matches exactly; an analogue one within half a register step (the device holds whole raw units)
    var tol = p.io === 'AO' ? 0.5 / (Number(p.write_scale) > 0 ? Number(p.write_scale) : 1) + 1e-9 : 0.5;
    var ok = Math.abs(Number(fb) - value) <= tol;
    var lat = Date.now() - t0;
    await db.query('UPDATE acs_commands SET status = ?, feedback = ?, confirmed_at = IF(? , NOW(), NULL), latency_ms = ?, error = ? WHERE id = ?',
      [ok ? 'confirmed' : 'failed', fb, ok, lat, ok ? null : 'feedback ' + fb + ' differs from the command ' + value, id]);
    // the value kept is what the device confirmed (37.6 written as raw 38 is 38), not what was asked
    await apply(p, ok ? (p.io === 'AO' ? Number(fb) : value) : p.value, Number(fb));
    // an emergency stop latched while this command waited for its feedback: the point is put to its safe value at once
    if (c.estop && source !== 'estop' && source !== 'failsafe' && p.safe_value !== null && p.value !== p.safe_value) {
      await event(c.id, p.id, 'estop', 'critical', c.code + ' ' + p.tag + ': command ' + no + ' completed during the emergency stop; returning it to ' + p.safe_value, opts.user_id);
      await run({ controller_id: c.id, point_id: p.id, action: 'set', value: p.safe_value, source: 'estop', user_id: opts.user_id, reason: 'emergency stop (command in flight)' });
    }
    if (!ok) await event(c.id, p.id, 'command_failed', 'serious', c.code + ' ' + p.tag + ': feedback ' + fb + ' differs from the command ' + value, opts.user_id);
  } catch (e) {
    clearTimeout(timer);
    await db.query('UPDATE acs_commands SET status = ?, latency_ms = ?, error = ? WHERE id = ?', [e.timeout ? 'timeout' : 'failed', Date.now() - t0, e.message.slice(0, 255), id]);
    await event(c.id, p.id, 'command_failed', 'serious', c.code + ' ' + p.tag + ': ' + e.message, opts.user_id);
    if (c.device_id) await devlog.log(c.device_id, e.timeout ? 'timeout' : 'error', 'command ' + no + ' ' + p.tag + ': ' + e.message);
  }
  var row = await db.one('SELECT * FROM acs_commands WHERE id = ?', [id]);
  realtime.publish('acs.devices', 'acs-command', { id: row.id, cmd_no: row.cmd_no, controller_id: c.id, tag: p.tag, status: row.status, value: value, source: source });
  return row;
}

// ------------------------------------------------------------------ E-stop, reset, mode, override
async function estop(controllerId, userId, reason) {
  await load();
  var ids = controllerId ? [Number(controllerId)] : Object.keys(cache.controllers).map(Number);
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    var c = cache.controllers[ids[i]];
    if (!c) continue;
    await write('UPDATE acs_controllers SET estop = 1, estop_at = NOW(), estop_by = ?, estop_reason = ? WHERE id = ?', [userId || null, reason || null, c.id]);
    c.estop = 1;
    c.estop_at = now();
    c.estop_reason = reason || null;
    await db.query("UPDATE acs_programs SET status = 'held', last_action = 'held: emergency stop' WHERE controller_id = ? AND enabled = 1", [c.id]);
    await event(c.id, null, 'estop', 'critical', 'EMERGENCY STOP ' + c.code + (reason ? ': ' + reason : ''), userId);
    var outs = Object.keys(cache.byTag[c.id]).map(function (t) { return cache.byTag[c.id][t]; })
      .filter(function (p) { return (p.io === 'DO' || p.io === 'AO') && p.safe_value !== null && p.value !== p.safe_value; });
    var results = [];
    if (c.comm_state === 'offline' || c.comm_state === 'unknown') {
      await event(c.id, null, 'estop', 'critical', c.code + ' is unreachable: the stop cannot be confirmed; its own fail-safe applies (' + (c.fail_safe || 'safe state') + ')', userId);
      out.push({ controller: c.code, unreachable: true, outputs: [] });
      continue;
    }
    for (var k = 0; k < outs.length; k++) {
      results.push(await command({ controller_id: c.id, point_id: outs[k].id, action: 'set', value: outs[k].safe_value, source: 'estop', user_id: userId, reason: reason || 'emergency stop' }));
    }
    out.push({ controller: c.code, outputs: results.map(function (r) { return { cmd_no: r.cmd_no, status: r.status }; }) });
  }
  return out;
}

async function reset(controllerId, userId, reason) {
  await load();
  var c = cache.controllers[controllerId];
  if (!c) throw new Refusal('Controller not found', 'not_found');
  if (!c.estop) throw new Refusal(c.code + ' is not in emergency stop', 'no_change');
  await write('UPDATE acs_controllers SET estop = 0 WHERE id = ?', [c.id]);
  await db.query("UPDATE acs_programs SET status = IF(enabled = 1, 'running', 'stopped'), last_action = 'released after E-stop reset' WHERE controller_id = ?", [c.id]);
  await event(c.id, null, 'reset', 'warning', 'E-stop reset on ' + c.code + ': ' + reason + ' (outputs stay in their safe state until commanded)', userId);
  await load();
  return cache.controllers[c.id];
}

async function setMode(controllerId, mode, userId, reason) {
  if (mode !== 'auto' && mode !== 'manual') throw new Refusal('Mode: auto or manual');
  await load();
  var c = cache.controllers[controllerId];
  if (!c) throw new Refusal('Controller not found', 'not_found');
  if (c.mode === mode) throw new Refusal(c.code + ' is already in ' + mode + ' mode', 'no_change');
  await write('UPDATE acs_controllers SET mode = ? WHERE id = ?', [mode, c.id]);
  await db.query("UPDATE acs_programs SET status = ?, last_action = ? WHERE controller_id = ? AND enabled = 1", [mode === 'auto' ? 'running' : 'held',
    mode === 'auto' ? 'resumed: automatic mode' : 'held: manual mode', c.id]);
  await event(c.id, null, 'mode', 'info', c.code + ' switched to ' + mode + ' mode' + (reason ? ': ' + reason : ''), userId);
  await load();
  return cache.controllers[c.id];
}

/** manual override is a hand switch on the panel: only the simulator can be switched from here */
async function setOverride(controllerId, pointId, on, userId) {
  await load();
  var c = cache.controllers[controllerId];
  if (!c) throw new Refusal('Controller not found', 'not_found');
  if (!c.simulated) throw new Refusal('Manual override is the hand switch on ' + c.code + '; it is read from the panel, not set from here');
  if (pointId) {
    var p = cache.points[pointId];
    if (!p || p.controller_id !== c.id) throw new Refusal('I/O point not found', 'not_found');
    await write('UPDATE acs_points SET override = ? WHERE id = ?', [on ? 1 : 0, p.id]);
    await event(c.id, p.id, 'override', 'warning', p.tag + ' manual override ' + (on ? 'ON' : 'off') + ' (simulated hand switch)', userId);
  } else {
    await write('UPDATE acs_controllers SET local_override = ? WHERE id = ?', [on ? 1 : 0, c.id]);
    await event(c.id, null, 'override', 'warning', c.code + ' panel manual override ' + (on ? 'ON' : 'off') + ' (simulated hand switch)', userId);
  }
  await load();
  return true;
}

async function setProfile(controllerId, profile, userId) {
  if (['normal', 'flaky', 'offline'].indexOf(profile) < 0) throw new Refusal('Simulator profile: normal, flaky or offline');
  await load();
  var c = cache.controllers[controllerId];
  if (!c) throw new Refusal('Controller not found', 'not_found');
  if (!c.simulated) throw new Refusal(c.code + ' is a physical controller');
  await write('UPDATE acs_controllers SET sim_profile = ? WHERE id = ?', [profile, c.id]);
  await event(c.id, null, 'program', 'info', c.code + ' simulator profile set to ' + profile, userId);
  flakyCount[c.id] = 0;
  await load();
  return cache.controllers[c.id];
}

// ------------------------------------------------------------------ the control loop
function commState(c) {
  if (!c.last_seen_at) return 'unknown';
  var age = (Date.now() - new Date(String(c.last_seen_at).replace(' ', 'T')).getTime()) / 1000;
  return age <= 35 ? 'online' : age <= 70 ? 'late' : 'offline';
}

async function refreshInputs(c) {
  var pts = Object.keys(cache.byTag[c.id]).map(function (t) { return cache.byTag[c.id][t]; });
  for (var i = 0; i < pts.length; i++) {
    var p = pts[i];
    if (p.io !== 'AI') continue;
    var v = null;
    if (p.source_sensor_id) {
      var r = await db.one("SELECT value FROM cps_readings WHERE sensor_id = ? AND metric = ? AND quality = 'ok' ORDER BY measured_at DESC LIMIT 1", [p.source_sensor_id, p.source_metric]);
      v = r ? Math.round(Number(r.value) * 100) / 100 : null;
    } else if (c.simulated && p.tag === 'AIR_TEMP') {
      var t = cache.byTag[c.id];
      var target = t.BURNER && t.BURNER.value > 0 && t.FAN_RUN && t.FAN_RUN.value > 0 ? (t.AIR_SET ? t.AIR_SET.value + 3 : 42) : 21;
      v = Math.round(((p.value === null ? 21 : p.value) + (target - (p.value === null ? 21 : p.value)) * 0.35) * 10) / 10;
    } else if (c.simulated && p.tag === 'GRAIN_MOIST') {
      var tt = cache.byTag[c.id];
      var drying = tt.BURNER && tt.BURNER.value > 0 && tt.CONVEYOR && tt.CONVEYOR.value > 0;
      v = Math.max(9, Math.round(((p.value === null ? 16 : p.value) - (drying ? 0.05 : 0)) * 100) / 100);
    } else continue;
    if (v !== null && v !== p.value) {
      p.value = v; p.feedback = v;
      await write('UPDATE acs_points SET value = ?, feedback = ?, updated_at = NOW() WHERE id = ?', [v, v, p.id]);
    }
  }
}

async function runPrograms(c) {
  var progs = db.num(await db.query('SELECT * FROM acs_programs WHERE controller_id = ? AND enabled = 1', [c.id]), ['setpoint', 'band', 'on_value', 'off_value']);
  for (var i = 0; i < progs.length; i++) {
    var g = progs[i];
    var inP = cache.byTag[c.id][g.input_tag];
    var outP = cache.byTag[c.id][g.output_tag];
    if (!inP || !outP || inP.value === null) continue;
    var x = inP.value;
    var want = null;
    if (g.direction === 'cool') want = x > g.setpoint + g.band ? g.on_value : x < g.setpoint - g.band ? g.off_value : null;
    else if (g.direction === 'heat') want = x < g.setpoint - g.band ? g.on_value : x > g.setpoint + g.band ? g.off_value : null;
    else if (g.direction === 'guard') want = x < g.setpoint && outP.value !== g.off_value ? g.off_value : null;
    var action = g.last_action;
    if (want !== null && want !== outP.value) {
      var r = await command({ controller_id: c.id, point_id: outP.id, action: 'set', value: want, source: 'program',
        reason: g.code + ': ' + g.input_tag + ' ' + x + ' against ' + g.setpoint + ' ± ' + g.band });
      action = r.status === 'rejected' ? 'held: ' + r.reject_reason : (r.status === 'confirmed' ? 'set ' : r.status + ' ') + g.output_tag + ' = ' + want + ' (' + g.input_tag + ' ' + x + ')';
      if (r.status === 'rejected' && g.last_action !== action) await event(c.id, outP.id, 'program', 'warning', g.code + ' ' + action);
    }
    var status = action && action.indexOf('held') === 0 ? 'held' : 'running';
    await db.query('UPDATE acs_programs SET last_run_at = NOW(), last_action = ?, status = ? WHERE id = ?', [action, status, g.id]);
  }
}

var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// A window ends at its own start + duration (also across midnight, and on a day not in its days); a schedule disabled
// while its window runs ends at once, so a schedule never leaves its output on.
async function runSchedules(c) {
  var rows = db.num(await db.query('SELECT * FROM acs_schedules WHERE controller_id = ? AND (enabled = 1 OR (last_start_at IS NOT NULL AND ' +
    '(last_end_at IS NULL OR last_end_at < last_start_at)))', [c.id]), ['value']);
  var t = new Date();
  for (var i = 0; i < rows.length; i++) {
    var s = rows[i];
    var p = cache.byTag[c.id][s.point_tag];
    if (!p) continue;
    var hm = s.at_time.split(':');
    var start = new Date(t.getFullYear(), t.getMonth(), t.getDate(), Number(hm[0]), Number(hm[1]), 0);
    var end = new Date(start.getTime() + s.duration_min * 60000);
    var startS = fmt(start);
    var today = s.days.split(',').map(function (x) { return x.trim(); }).indexOf(DAYS[t.getDay()]) >= 0;
    var running = !!s.last_start_at && (!s.last_end_at || String(s.last_end_at) < String(s.last_start_at));
    var runEnd = running ? new Date(new Date(String(s.last_start_at).replace(' ', 'T')).getTime() + s.duration_min * 60000) : null;
    if (running && (!Number(s.enabled) || t >= runEnd)) {
      var r2 = await command({ controller_id: c.id, point_id: p.id, action: 'set', value: p.safe_value === null ? 0 : p.safe_value, source: 'schedule',
        reason: 'schedule end: ' + s.name + (Number(s.enabled) ? '' : ' (disabled)') });
      await db.query('UPDATE acs_schedules SET last_end_at = NOW(), last_result = ? WHERE id = ?', [(r2.status === 'rejected' ? 'end: ' + r2.reject_reason : 'ended: ' + r2.status).slice(0, 160), s.id]);
    } else if (!running && Number(s.enabled) && today && t >= start && t < end && (!s.last_start_at || String(s.last_start_at) < startS)) {
      var r = await command({ controller_id: c.id, point_id: p.id, action: 'set', value: s.value, source: 'schedule', reason: 'schedule: ' + s.name });
      // a refused start is not a running window: it is marked ended at once, so no end command follows
      await db.query('UPDATE acs_schedules SET last_start_at = NOW(), last_end_at = IF(?, NOW(), last_end_at), last_result = ? WHERE id = ?',
        [r.status === 'rejected', (r.status === 'rejected' ? 'start refused: ' + r.reject_reason : 'started: ' + r.status).slice(0, 160), s.id]);
    }
  }
}

async function tick() {
  if (state.paused || maintenance.on) return;
  try {
    await load();
    var simOn = (await settings.get('acs.simulator', '1')) === '1';
    var ids = Object.keys(cache.controllers);
    for (var i = 0; i < ids.length; i++) {
      var c = cache.controllers[ids[i]];
      if (c.simulated && simOn && c.sim_profile !== 'offline') {
        await write('UPDATE acs_controllers SET last_seen_at = NOW() WHERE id = ?', [c.id]);
        c.last_seen_at = now();
      } else if (!c.simulated && c.device_id) {
        var d = await db.one('SELECT last_seen_at FROM iot_devices WHERE id = ?', [c.device_id]);
        if (d && d.last_seen_at && d.last_seen_at !== c.last_seen_at) await write('UPDATE acs_controllers SET last_seen_at = ? WHERE id = ?', [d.last_seen_at, c.id]);
      }
      var st = commState(c);
      if (st !== c.comm_state) {
        await write('UPDATE acs_controllers SET comm_state = ? WHERE id = ?', [st, c.id]);
        if (st === 'offline') {
          await event(c.id, null, 'comm_failure', 'serious', c.code + ' lost communication with the server; it applies its own fail-safe: ' + (c.fail_safe || 'safe state'));
          if (c.simulated) {
            var outs = Object.keys(cache.byTag[c.id]).map(function (t) { return cache.byTag[c.id][t]; })
              .filter(function (p) { return (p.io === 'DO' || p.io === 'AO') && p.safe_value !== null && p.value !== p.safe_value; });
            for (var k = 0; k < outs.length; k++) await apply(outs[k], outs[k].safe_value, outs[k].safe_value);
            if (outs.length) await event(c.id, null, 'failsafe', 'warning', c.code + ' fail-safe: ' + outs.map(function (p) { return p.tag + '=' + p.safe_value; }).join(', '));
          }
          await db.query("UPDATE acs_programs SET status = 'held', last_action = 'held: controller offline' WHERE controller_id = ? AND enabled = 1", [c.id]);
          if (c.device_id) await devlog.log(c.device_id, 'offline', 'ACS controller lost communication');
        } else if (st === 'online' && (c.comm_state === 'offline' || c.comm_state === 'late')) {
          await event(c.id, null, 'comm_failure', 'info', c.code + ' communication restored');
        }
        c.comm_state = st;
        realtime.publish('acs.devices', 'controller-state', { controller_id: c.id, code: c.code, comm_state: st });
      }
      if (st === 'offline' || st === 'unknown') continue;
      await refreshInputs(c);
      if (c.estop || c.local_override || c.mode !== 'auto') continue;
      await runPrograms(c);
      await runSchedules(c);
    }
    state.ticks++;
    state.last_tick = now();
  } catch (e) {
    console.error('ACS loop:', e.message);
  }
}

/** effect of the greenhouse outputs on the climate the CPS simulator produces (closed loop of the simulation) */
function greenhouseEffect(greenhouseId) {
  var cid = Object.keys(cache.controllers).filter(function (k) { return cache.controllers[k].greenhouse_id === greenhouseId; })[0];
  if (!cid) return null;
  var t = cache.byTag[cid];
  var v = function (tag) { return t[tag] && t[tag].value > 0 ? t[tag].value : 0; };
  var vent = v('VENT') / 100;
  return { temperature: -5 * vent + 3.5 * (v('HEATER') ? 1 : 0), humidity: -10 * vent - 6 * (v('FAN') ? 1 : 0) + 12 * (v('MIST') ? 1 : 0),
    co2: 350 * (v('CO2_DOSE') ? 1 : 0) - 250 * vent, light: 9000 * (v('LAMPS') ? 1 : 0) };
}

function start() {
  if (state.running) return;
  state.running = true;
  // commands still 'sent' were cut off by a restart of the service: their outcome is unknown, so they are marked failed
  // (the device may have acted; the next input refresh shows its state)
  db.query("UPDATE acs_commands SET status = 'failed', error = 'service restarted before the feedback arrived; check the output' WHERE status = 'sent'")
    .catch(function (e) { console.error('ACS: marking interrupted commands failed: ' + e.message); });
  load().then(tick);
  state.timer = setInterval(tick, LOOP_MS);
}

module.exports = { start: start, tick: tick, load: load, command: command, estop: estop, reset: reset, setMode: setMode, setOverride: setOverride,
  setProfile: setProfile, greenhouseEffect: greenhouseEffect, state: state, cache: cache, Refusal: Refusal };
