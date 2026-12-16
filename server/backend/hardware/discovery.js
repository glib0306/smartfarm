// Device discovery (roadmap R3): finds devices that answer but are not in the device register yet. Nothing is registered
// automatically; the result lists what answered, and whether a registered device already has that address.
//   modbus_tcp  hosts of a range (10.20.1.1-60, or 10.20.1.0/24) on a port: TCP connect, then a read of holding register 0
//   modbus_rtu  unit numbers (1-32) behind a serial-to-Ethernet gateway: a read of holding register 0 for each, one at a time
//   mqtt        devices that published to smartfarm/<device ID>/readings on the broker the server is connected to
var db = require('../core/db');
var h = require('../core/http');
var modbus = require('./modbus');

var MAX_HOSTS = 256;
var MAX_UNITS = 247;

function ipToInt(ip) {
  var p = String(ip).split('.').map(Number);
  if (p.length !== 4 || p.some(function (x) { return !(x >= 0 && x <= 255 && Math.round(x) === x); })) return null;
  return ((p[0] * 256 + p[1]) * 256 + p[2]) * 256 + p[3];
}
function intToIp(n) { return [Math.floor(n / 16777216) % 256, Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].join('.'); }

/** "10.20.1.1-60", "10.20.1.1-10.20.1.60", "10.20.1.0/24" or one address -> list of addresses */
function hostRange(text) {
  var t = String(text || '').trim();
  var m;
  var from;
  var to;
  if ((m = /^([\d.]+)\/(\d{1,2})$/.exec(t))) {
    var base = ipToInt(m[1]);
    var bits = Number(m[2]);
    if (base === null || bits < 24 || bits > 32) throw h.fail(400, 'A network range is /24 .. /32 (at most ' + MAX_HOSTS + ' addresses)');
    var size = Math.pow(2, 32 - bits);
    from = base - (base % size) + (size > 2 ? 1 : 0);
    to = base - (base % size) + size - (size > 2 ? 2 : 1);
  } else if ((m = /^([\d.]+)-([\d.]+)$/.exec(t))) {
    from = ipToInt(m[1]);
    to = /^\d{1,3}$/.test(m[2]) ? (from === null ? null : from - (from % 256) + Number(m[2])) : ipToInt(m[2]);
  } else {
    from = to = ipToInt(t);
  }
  if (from === null || to === null || to < from) throw h.fail(400, 'Hosts: an address, a range (10.20.1.1-60) or a network (10.20.1.0/24)');
  if (to - from + 1 > MAX_HOSTS) throw h.fail(400, 'At most ' + MAX_HOSTS + ' addresses at a time');
  var out = [];
  for (var n = from; n <= to; n++) out.push(intToIp(n));
  return out;
}
/** "1-32" or "1,2,5" -> unit numbers */
function unitRange(text) {
  var out = [];
  String(text || '1-16').split(',').forEach(function (part) {
    var m = /^\s*(\d{1,3})\s*(?:-\s*(\d{1,3}))?\s*$/.exec(part);
    if (!m) throw h.fail(400, 'Units: numbers or ranges, e.g. 1-32 or 1,2,5');
    for (var u = Number(m[1]); u <= Number(m[2] || m[1]); u++) if (out.indexOf(u) < 0) out.push(u);
  });
  if (!out.length || out.some(function (u) { return u < 1 || u > MAX_UNITS; })) throw h.fail(400, 'Units are 1 .. ' + MAX_UNITS);
  return out;
}

async function registered(iface) {
  return db.query("SELECT id, device_no, name, address, conn_config, status FROM iot_devices WHERE interface = ? AND status <> 'retired'", [iface]);
}

/** runs fn over items with at most `width` at a time */
async function pool(items, width, fn) {
  var out = new Array(items.length);
  var next = 0;
  async function worker() { while (next < items.length) { var i = next++; out[i] = await fn(items[i]); } }
  var ws = [];
  for (var k = 0; k < Math.min(width, items.length); k++) ws.push(worker());
  await Promise.all(ws);
  return out;
}

async function modbusTcp(o) {
  var hosts = hostRange(o.hosts);
  var port = Number(o.port) || 502;
  var unit = Number(o.unit_id) || 1;
  var timeout = Math.min(3000, Math.max(200, Number(o.timeout_ms) || 700));
  var known = await registered('modbus_tcp');
  var results = await pool(hosts, 32, async function (host) {
    var m = modbus.master({ transport: 'tcp', host: host, port: port, unit: unit, timeout_ms: timeout });
    try {
      var r = await m.readHolding(0, 1);
      return { address: host + ':' + port, unit_id: unit, answer: 'holding register 0 = ' + r.values[0], latency_ms: r.latency_ms };
    } catch (e) {
      // a Modbus exception is an answer too: something speaks Modbus there
      if (/Modbus exception/.test(e.message)) return { address: host + ':' + port, unit_id: unit, answer: e.message };
      return null;
    }
  });
  return results.filter(Boolean).map(function (r) {
    var dev = known.filter(function (d) { return d.address === r.address; })[0];
    return Object.assign(r, { registered: dev ? dev.device_no : null });
  });
}

async function modbusRtu(o) {
  var drivers = require('./drivers');
  var link = drivers.linkOf({ interface: 'modbus_rtu', address: o.gateway, conn_config: '' }, Math.min(2000, Math.max(100, Number(o.timeout_ms) || 300)));
  var units = unitRange(o.units);
  var known = await registered('modbus_rtu');
  var out = [];
  for (var i = 0; i < units.length; i++) {
    var m = modbus.master(Object.assign({}, link, { unit: units[i] }));
    var r = null;
    try { var a = await m.readHolding(0, 1); r = { answer: 'holding register 0 = ' + a.values[0], latency_ms: a.latency_ms }; } catch (e) {
      if (/Modbus exception/.test(e.message)) r = { answer: e.message };
      else if (!/no answer/.test(e.message)) throw h.fail(409, e.message, { warning: true }); // the gateway itself cannot be reached
    }
    if (!r) continue;
    var gw = link.host + ':' + link.port;
    var dev = known.filter(function (d) {
      var c = drivers.conf(d.conn_config);
      var dl;
      try { dl = drivers.linkOf(d, 1000); } catch (e) { return false; }
      return (dl.host + ':' + dl.port === gw || c.gateway === gw) && dl.unit === units[i];
    })[0];
    out.push(Object.assign({ address: gw, unit_id: units[i], registered: dev ? dev.device_no : null }, r));
  }
  return out;
}

async function mqttDevices() {
  var hub = require('./mqttHub');
  var seen = hub.seenDevices();
  var known = await db.query('SELECT device_no, interface FROM iot_devices WHERE status <> \'retired\'');
  return seen.map(function (s) {
    var dev = known.filter(function (d) { return d.device_no === s.device_id; })[0];
    return { device_id: s.device_id, topic: s.topic, last_at: s.last_at, messages: s.messages, sample: s.sample,
      registered: dev ? dev.device_no + (dev.interface !== 'mqtt' ? ' (interface ' + dev.interface + ')' : '') : null };
  });
}

/** { kind, ... } -> { kind, scanned, found: [...] } */
async function discover(o) {
  o = o || {};
  var t0 = Date.now();
  var found;
  var scanned;
  if (o.kind === 'modbus_tcp') { scanned = hostRange(o.hosts).length + ' addresses'; found = await modbusTcp(o); }
  else if (o.kind === 'modbus_rtu') { scanned = unitRange(o.units).length + ' units'; found = await modbusRtu(o); }
  else if (o.kind === 'mqtt') { scanned = 'messages on smartfarm/+/readings'; found = await mqttDevices(); }
  else throw h.fail(400, 'kind: modbus_tcp, modbus_rtu or mqtt');
  return { kind: o.kind, scanned: scanned, seconds: Math.round((Date.now() - t0) / 100) / 10, found: found,
    new_devices: found.filter(function (f) { return !f.registered; }).length };
}

module.exports = { discover: discover, hostRange: hostRange, unitRange: unitRange };
