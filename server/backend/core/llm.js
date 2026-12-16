// Local AI: a language model served by Ollama on this computer (sys_settings ai.url, ai.model). Nothing leaves the
// machine. Used to write analysis notes from figures the application has computed; every number in the notes is
// checked against those figures (checkNumbers), so a note with a number that is not in the data is marked.
var http = require('http');
var url = require('url');
var settings = require('./settings');

async function config() {
  var u = await settings.get('ai.url', null);
  var m = await settings.get('ai.model', null);
  if (!u || !m) throw Object.assign(new Error('The local AI is not configured: set ai.url and ai.model in the system settings'), { status: 409 });
  return { url: u, model: m };
}

function call(base, path, body, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var p = url.parse(base + path);
    var data = body ? JSON.stringify(body) : null;
    var req = http.request({ hostname: p.hostname, port: p.port, path: p.path, method: body ? 'POST' : 'GET',
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, function (res) {
      var s = '';
      res.setEncoding('utf8');
      res.on('data', function (d) { s += d; });
      res.on('end', function () {
        var j;
        try { j = JSON.parse(s); } catch (e) { return reject(new Error('The local AI answered with something that is not JSON')); }
        if (res.statusCode >= 400) return reject(new Error('Local AI: ' + ((j && j.error) || res.statusCode)));
        resolve(j);
      });
    });
    req.setTimeout(timeoutMs, function () { req.abort(); reject(new Error('The local AI did not answer within ' + Math.round(timeoutMs / 1000) + ' s')); });
    req.on('error', function (e) { reject(new Error('The local AI server is not reachable at ' + base + ' (' + e.code + ')')); });
    if (data) req.write(data);
    req.end();
  });
}

// is the server up and the model installed?
async function status() {
  var c = await config();
  try {
    var tags = await call(c.url, '/api/tags', null, 4000);
    var names = (tags.models || []).map(function (m) { return m.name; });
    var ok = names.some(function (n) { return n === c.model || n === c.model + ':latest'; });
    return { url: c.url, model: c.model, reachable: true, installed: ok,
      message: ok ? null : 'The model ' + c.model + ' is not installed in the local AI server (ollama pull ' + c.model + ').' };
  } catch (e) {
    return { url: c.url, model: c.model, reachable: false, installed: false, message: e.message };
  }
}

// one answer to a prompt; low temperature so the wording stays close to the figures
async function generate(system, prompt) {
  var c = await config();
  var t0 = Date.now();
  var body = { model: c.model, system: system, prompt: prompt, stream: false, options: { temperature: 0.2, num_predict: 500 } };
  var asked = async function () {
    try {
      return await call(c.url, '/api/generate', body, 240000);
    } catch (e) {
      // the first request after the AI server starts can be reset while it loads the model: try once more
      if (!/ECONNRESET/.test(e.message)) throw e;
      return call(c.url, '/api/generate', body, 240000);
    }
  };
  // recorded in the AI inference log (core/inferenceLog.js)
  var out = await require('./inferenceLog').track('llm', c.model, Buffer.byteLength(String(system) + String(prompt)), asked(),
    function (j) { return Buffer.byteLength(String((j && j.response) || '')); });
  return { text: String(out.response || '').trim(), model: c.model, ms: Date.now() - t0 };
}

// every number of a JSON value, for checking
function numbersOf(v, out) {
  out = out || [];
  if (typeof v === 'number' && isFinite(v)) out.push(v);
  else if (Array.isArray(v)) v.forEach(function (x) { numbersOf(x, out); });
  else if (v && typeof v === 'object') Object.keys(v).forEach(function (k) { numbersOf(v[k], out); });
  return out;
}

// The numbers a sentence uses that do not appear in the facts (allowing the rounding of a figure to fewer decimals,
// percentages written from shares, and counts up to 10).
function checkNumbers(text, facts) {
  var known = numbersOf(facts);
  var found = String(text).replace(/(\d),(\d{3})/g, '$1$2').match(/-?\d+(\.\d+)?/g) || [];
  return found.filter(function (s) {
    var x = Number(s);
    if (Math.abs(x) <= 10 && /^-?\d+$/.test(s)) return false;
    var dec = (s.split('.')[1] || '').length;
    var tol = 0.5 * Math.pow(10, -dec) + 1e-9;
    return !known.some(function (k) {
      return Math.abs(k - x) <= tol || Math.abs(Math.abs(k) - Math.abs(x)) <= tol || Math.abs(k * 100 - x) <= tol;
    });
  });
}

module.exports = { config: config, status: status, generate: generate, checkNumbers: checkNumbers };
