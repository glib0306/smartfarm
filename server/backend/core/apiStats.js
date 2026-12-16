// API request statistics for the server console (mock-up "API & WebSocket"): requests per endpoint group since the server
// started, status classes, response times, and requests per minute for the last hour. Kept in memory only.
var started = Date.now();
var groups = {};
var minutes = []; // [{ t: minute start ms, n, err }] newest last, at most 60
var totals = { n: 0, err: 0, ms: 0 };
// by system: ERP (/api/erp), CPS (/api/cps, /api/cps-feed), System (server console: system, hw, backup, auth), MES (the rest)
var SYSTEMS = ['ERP', 'MES', 'CPS', 'System'];
var bySystem = {};
SYSTEMS.forEach(function (k) { bySystem[k] = { n: 0, err: 0, ms: 0, methods: {} }; });

function systemOf(req) {
  var seg = String(req.originalUrl || req.url).split('?')[0].replace(/^\/api(?=\/|$)/, '').split('/').filter(Boolean)[0] || '';
  if (seg === 'erp') return 'ERP';
  if (seg === 'cps' || seg === 'cps-feed') return 'CPS';
  if (['system', 'hw', 'backup', 'auth', 'health'].indexOf(seg) >= 0) return 'System';
  return 'MES';
}

// /api/erp/lm/fields/12 -> GET /erp/lm/fields/:id ; keeps at most three segments so the list stays short
function groupOf(req) {
  var segs = String(req.originalUrl || req.url).split('?')[0].replace(/^\/api(?=\/|$)/, '').split('/').filter(Boolean).slice(0, 3).map(function (s) { return /^\d+$/.test(s) || /^[0-9a-f-]{20,}$/i.test(s) ? ':id' : s; });
  return req.method + ' /' + segs.join('/');
}

function tick(now, isErr, sys) {
  var m = now - (now % 60000);
  var last = minutes[minutes.length - 1];
  if (!last || last.t !== m) { last = { t: m, n: 0, err: 0, sys: {} }; minutes.push(last); if (minutes.length > 60) minutes.shift(); }
  last.n++;
  last.sys[sys] = (last.sys[sys] || 0) + 1;
  if (isErr) last.err++;
}

function middleware(req, res, next) {
  var t0 = Date.now();
  res.on('finish', function () {
    var ms = Date.now() - t0;
    var key = groupOf(req);
    var g = groups[key] || (groups[key] = { endpoint: key, n: 0, s2: 0, s4: 0, s5: 0, ms: 0, max_ms: 0, last: 0 });
    var cls = Math.floor(res.statusCode / 100);
    g.n++; g.ms += ms; g.last = Date.now();
    if (ms > g.max_ms) g.max_ms = ms;
    if (cls === 5) g.s5++; else if (cls === 4) g.s4++; else g.s2++;
    totals.n++; totals.ms += ms;
    if (cls === 5) totals.err++;
    var sys = systemOf(req);
    var b = bySystem[sys];
    b.n++; b.ms += ms; if (cls === 5) b.err++;
    b.methods[req.method] = (b.methods[req.method] || 0) + 1;
    tick(Date.now(), cls === 5, sys);
  });
  next();
}

function stats() {
  var now = Date.now();
  var list = Object.keys(groups).map(function (k) {
    var g = groups[k];
    return { endpoint: g.endpoint, requests: g.n, ok: g.s2, client_errors: g.s4, server_errors: g.s5, avg_ms: Math.round(g.ms / g.n), max_ms: g.max_ms,
      last: new Date(g.last).toISOString() };
  }).sort(function (a, b) { return b.requests - a.requests; });
  var lastHour = [];
  for (var i = 59; i >= 0; i--) {
    var t = now - (now % 60000) - i * 60000;
    var m = minutes.filter(function (x) { return x.t === t; })[0];
    var row = { t: new Date(t).toISOString(), requests: m ? m.n : 0, errors: m ? m.err : 0 };
    SYSTEMS.forEach(function (k) { row[k] = m && m.sys ? m.sys[k] || 0 : 0; });
    lastHour.push(row);
  }
  return { since: new Date(started).toISOString(), requests: totals.n, server_errors: totals.err, avg_ms: totals.n ? Math.round(totals.ms / totals.n) : 0,
    last_minute: lastHour[lastHour.length - 1].requests, endpoints: list.slice(0, 200), endpoint_count: list.length, per_minute: lastHour,
    systems: SYSTEMS.map(function (k) { var b = bySystem[k]; return { system: k, requests: b.n, server_errors: b.err, avg_ms: b.n ? Math.round(b.ms / b.n) : 0, methods: b.methods }; }) };
}

module.exports = { middleware: middleware, stats: stats };
