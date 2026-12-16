// HTTP devices (roadmap R3): devices and gateways that serve their measurements as JSON over HTTP or HTTPS. The poller
// (hardware/poller.js) reads them at the device's interval into its CPS sensor, through the normal intake (quality checks,
// alarms). A device takes part when its connection settings name the readings URL; devices that post to /api/cps/ingest
// themselves have neither line and are left alone. Connection settings (iot_devices.conn_config), one per line:
//   path=/readings              the URL on the device's address (host[:port], port 80), or
//   url=http://10.20.2.11:8080/api/v1/values   the full URL (http or https)
//   fingerprint=AB:CD:...       HTTPS with the device's own certificate: trusted by its SHA-256 fingerprint
//   header.<Name>=<value>       extra request headers, e.g. header.Authorization=Bearer abc
//   json.<metric>=<path>[*scale][+offset]   where a metric is in the answer: data.temp*0.1, values[2], sensors[0].rh
//   time=<path>                 where the measuring time is in the answer (otherwise the time of the poll)
// Without json.* lines the answer must have one of the formats of an MQTT reading: {"temperature": 21.5, "humidity": 60}
// or [{"metric": "temperature", "value": 21.5, "measured_at": "2026-12-15 10:00:00"}].
var http = require('http');
var https = require('https');
var urlLib = require('url');
var tls = require('tls');

var MAX_BYTES = 256 * 1024;

function conf(device) { return require('./drivers').conf(device.conn_config); }

/** the readings URL of a device, or null when it does not serve one */
function urlOf(device) {
  var c = conf(device);
  if (c.url) return /^https?:\/\//i.test(c.url) ? c.url : null;
  if (!c.path) return null;
  var hp = require('./drivers').hostPort(device.address, 80);
  if (!hp) return null;
  return 'http://' + hp.host + ':' + hp.port + (c.path.charAt(0) === '/' ? '' : '/') + c.path;
}

function fingerprintOf(fp) { return String(fp || '').replace(/[^0-9a-f]/gi, '').toUpperCase(); }

/** an agent whose TLS connections are accepted only with this certificate (SHA-256 fingerprint), checked when the
 * handshake ends and before the request (with its headers) is written; used for https and wss (hardware/wsHub.js) */
function pinnedAgent(fingerprint) {
  var agent = new https.Agent({ keepAlive: false });
  agent.createConnection = function (options, done) {
    var called = false;
    function once(e, s) { if (!called) { called = true; done(e, s); } }
    var s = tls.connect(Object.assign({}, options, { rejectUnauthorized: false }));
    s.once('secureConnect', function () {
      var got = fingerprintOf((s.getPeerCertificate() || {}).fingerprint256);
      if (got === fingerprintOf(fingerprint)) return once(null, s);
      s.destroy();
      once(new Error('the device\'s certificate (SHA-256 ' + (got || 'none') + ') is not the trusted one'));
    });
    s.once('error', function (e) { once(e); });
  };
  return agent;
}

/** GET a URL: { status, text, body (Buffer), ms }; rejects on a network error, a timeout, a wrong certificate or an answer
 * over opts.maxBytes (256 KB) */
function get(u, opts) {
  opts = opts || {};
  return new Promise(function (resolve, reject) {
    var p = urlLib.parse(u);
    var secure = p.protocol === 'https:';
    var headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    var t0 = Date.now();
    if (opts.fingerprint && !secure) return reject(new Error('fingerprint= needs an https:// address'));
    var limit = opts.timeoutMs || 5000;
    var req = (secure ? https : http).request({ hostname: p.hostname, port: p.port || (secure ? 443 : 80), path: p.path, method: 'GET', headers: headers,
      agent: secure && opts.fingerprint ? pinnedAgent(opts.fingerprint) : false }, function (res) {
      res.on('aborted', function () { reject(new Error('the connection to ' + p.host + ' was closed before the answer was complete')); });
      var parts = [];
      var size = 0;
      res.on('data', function (d) {
        size += d.length;
        var max = opts.maxBytes || MAX_BYTES;
        if (size > max) { req.abort(); reject(new Error('the answer is larger than ' + Math.round(max / 1024) + ' KB')); return; }
        parts.push(d);
      });
      res.on('end', function () {
        clearTimeout(whole);
        if (!res.complete) return reject(new Error('the connection to ' + p.host + ' was closed before the answer was complete'));
        var body = Buffer.concat(parts);
        resolve({ status: res.statusCode, text: body.toString('utf8'), body: body, ms: Date.now() - t0 });
      });
    });
    // the whole exchange, not only the pauses between packets, has to fit in the time limit
    var whole = setTimeout(function () { req.abort(); reject(new Error('no answer from ' + p.host + ' within ' + Math.round(limit / 1000) + ' s (timeout)')); }, limit);
    req.on('close', function () { clearTimeout(whole); });
    req.on('error', function (e) {
      reject(new Error(e.code === 'ECONNREFUSED' ? p.host + ' refused the connection' : e.message));
    });
    req.end();
  });
}

/** "data.values[2]*0.1+3" -> { path: ['data', 'values', 2], scale, offset } or throws */
function parseSpec(spec) {
  var m = /^([A-Za-z0-9_$-]+(?:\[\d+\]|\.[A-Za-z0-9_$-]+)*)(?:\*(-?[\d.]+(?:e-?\d+)?))?(?:\+(-?[\d.]+))?$/i.exec(String(spec).replace(/\s+/g, ''));
  if (!m) throw new Error('"' + spec + '": use a path such as data.temp, values[2] or sensors[0].rh, then *scale and +offset if needed');
  var path = [];
  m[1].replace(/([^.[\]]+)|\[(\d+)\]/g, function (all, name, idx) { path.push(name !== undefined ? name : Number(idx)); return all; });
  return { path: path, scale: m[2] === undefined ? 1 : Number(m[2]), offset: m[3] === undefined ? 0 : Number(m[3]) };
}
function at(obj, path) {
  var v = obj;
  for (var i = 0; i < path.length; i++) {
    if (v === null || v === undefined || typeof v !== 'object') return undefined;
    v = v[path[i]];
  }
  return v;
}

/** turns a JSON answer into [{ metric, value, measured_at }] with the device's json.* lines, or the MQTT formats */
function readingsFrom(device, j) {
  var c = conf(device);
  var keys = Object.keys(c).filter(function (k) { return /^json\.[a-z_][a-z0-9_]{0,19}$/i.test(k); });
  if (!keys.length) return require('./mqttHub').parseReadings(Buffer.from(JSON.stringify(j)));
  var when = null;
  if (c.time) {
    var t = at(j, parseSpec(c.time).path);
    if (t !== undefined && t !== null && t !== '') when = String(t);
  }
  return keys.map(function (k) {
    var s = parseSpec(c[k]);
    var raw = at(j, s.path);
    var n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    if (!isFinite(n)) throw new Error(k + ': no number at ' + c[k].replace(/[*+].*$/, '') + ' in the answer');
    return { metric: k.slice(5), value: Math.round((n * s.scale + s.offset) * 10000) / 10000, measured_at: when };
  });
}

/** reads a device once: { list: [{ metric, value, measured_at }], status, ms, url } */
async function read(device, timeoutMs) {
  var u = urlOf(device);
  if (!u) throw new Error('no readings URL: set path=/... (on the device\'s address) or url=http(s)://... in the connection settings');
  var c = conf(device);
  var headers = {};
  Object.keys(c).forEach(function (k) { if (/^header\.[A-Za-z0-9-]{1,40}$/.test(k)) headers[k.slice(7)] = c[k]; });
  var r = await get(u, { headers: headers, fingerprint: c.fingerprint || null, timeoutMs: timeoutMs });
  if (r.status !== 200) throw new Error('HTTP ' + r.status + ' from ' + u);
  var j;
  try { j = JSON.parse(r.text); } catch (e) { throw new Error('the answer of ' + u + ' is not JSON'); }
  return { list: readingsFrom(device, j), status: r.status, ms: r.ms, url: u };
}

/** connection test: one read, what came back */
async function test(device, timeoutMs) {
  try {
    var r = await read(device, timeoutMs);
    return { ok: true, latency_ms: r.ms, detail: 'HTTP GET ' + r.url + ': ' + r.list.length + ' readings (' +
      r.list.slice(0, 4).map(function (x) { return x.metric + ' ' + x.value; }).join(', ') + (r.list.length > 4 ? ', ...' : '') + ')' };
  } catch (e) { return { ok: false, detail: e.message }; }
}

module.exports = { urlOf: urlOf, read: read, test: test, parseSpec: parseSpec, readingsFrom: readingsFrom, get: get, pinnedAgent: pinnedAgent };
