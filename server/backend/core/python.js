// Bridge to the Python analytics engine: python analytics/run.py <command>, JSON in via stdin, JSON out via stdout.
var spawn = require('child_process').spawn;
var path = require('path');
var config = require('./config');

// every run is recorded in the AI inference log (core/inferenceLog.js)
function run(command, data, timeoutMs) {
  var input = JSON.stringify(data || {});
  var outBytes = 0;
  return require('./inferenceLog').track('python', command, Buffer.byteLength(input), runOnce(command, input, timeoutMs, function (n) { outBytes = n; }),
    function () { return outBytes; });
}

function runOnce(command, input, timeoutMs, outSize) {
  return new Promise(function (resolve, reject) {
    var proc = spawn(config.python, [path.join(config.analyticsDir, 'run.py'), command], { windowsHide: true });
    var out = '';
    var err = '';
    var timer = setTimeout(function () { proc.kill(); reject(new Error('Python analytics timed out: ' + command)); },
      timeoutMs || 120000);
    proc.stdout.on('data', function (d) { out += d; });
    proc.stderr.on('data', function (d) { err += d; });
    proc.on('error', function (e) { clearTimeout(timer); reject(new Error('Cannot start Python (' + config.python + '): ' + e.message)); });
    proc.on('close', function () {
      clearTimeout(timer);
      outSize(Buffer.byteLength(out));
      var parsed;
      try { parsed = JSON.parse(out); } catch (e) { return reject(new Error('Python output invalid: ' + (err || out).slice(0, 500))); }
      if (parsed && parsed.error) return reject(new Error('Analytics error: ' + parsed.error));
      resolve(parsed);
    });
    proc.stdin.write(input);
    proc.stdin.end();
  });
}

module.exports = { run: run };
