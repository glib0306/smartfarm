// Collects the pinned binaries for the desktop build into server/vendor/ and checks their SHA-256 (server/desktop/vendor.json).
//   node server/tools/fetch-vendor.js                 check vendor/, copy what is missing from local caches
//   node server/tools/fetch-vendor.js --from <folder> also copy from a folder (e.g. a USB stick with another computer's vendor/)
//   node server/tools/fetch-vendor.js --online        also download what is still missing (needs internet once)
// A file whose checksum does not match is never used.
'use strict';
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var https = require('https');

var srv = path.join(__dirname, '..'); // the server folder
var vendorDir = path.join(srv, 'vendor');
var manifest = JSON.parse(fs.readFileSync(path.join(srv, 'desktop', 'vendor.json'), 'utf8'));
var args = process.argv.slice(2);
var online = args.indexOf('--online') >= 0;
var fromIdx = args.indexOf('--from');
var from = fromIdx >= 0 ? args[fromIdx + 1] : null;

function sha256(file) {
  return new Promise(function (resolve, reject) {
    var h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', function (d) { h.update(d); }).on('end', function () { resolve(h.digest('hex')); }).on('error', reject);
  });
}

// "%VAR%/a/*/b": environment variables and one level of * per path segment
function expand(pattern) {
  var p = pattern.replace(/%([^%]+)%/g, function (_m, v) { return process.env[v] || process.env[v.toUpperCase()] || '\u0000'; });
  if (p.indexOf('\u0000') >= 0) return [];
  var parts = p.split(/[\\/]/);
  var found = [parts[0] + path.sep];
  parts.slice(1).forEach(function (seg) {
    var next = [];
    found.forEach(function (dir) {
      if (seg === '*') {
        try { fs.readdirSync(dir).forEach(function (n) { next.push(path.join(dir, n)); }); } catch (e) { /* not there */ }
      } else next.push(path.join(dir, seg));
    });
    found = next;
  });
  return found.filter(function (f) { try { return fs.statSync(f).isFile(); } catch (e) { return false; } });
}

function download(url, dest, redirects) {
  return new Promise(function (resolve, reject) {
    https.get(url, { headers: { 'User-Agent': 'smartfarm-build' } }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (redirects || 0) < 8) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), dest, (redirects || 0) + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + ' for ' + url)); }
      var total = +res.headers['content-length'] || 0;
      var got = 0;
      var last = 0;
      var out = fs.createWriteStream(dest);
      res.on('data', function (d) {
        got += d.length;
        if (total && Date.now() - last > 1000) { last = Date.now(); process.stdout.write('    ' + Math.round(got * 100 / total) + '%\r'); }
      });
      res.pipe(out);
      out.on('finish', function () { out.close(function () { resolve(); }); });
      out.on('error', reject);
    }).on('error', reject);
  });
}

async function verifiedCopy(src, item, dest) {
  var h = await sha256(src);
  if (item.sha256.indexOf(h) < 0) { console.log('    ' + src + ': checksum does not match, not used'); return false; }
  if (path.resolve(src) !== path.resolve(dest)) fs.copyFileSync(src, dest);
  return true;
}

async function main() {
  fs.mkdirSync(vendorDir, { recursive: true });
  var missing = [];
  for (var i = 0; i < manifest.files.length; i++) {
    var item = manifest.files[i];
    var dest = path.join(vendorDir, item.name);
    console.log(item.name + '  (' + item.what + ')');
    var ok = false;
    if (fs.existsSync(dest)) {
      ok = item.sha256.indexOf(await sha256(dest)) >= 0;
      if (!ok) { console.log('    vendor copy has a wrong checksum: removed'); fs.unlinkSync(dest); }
    }
    var candidates = (from ? [path.join(from, item.name)] : []).concat(...item.local.map(expand));
    for (var c = 0; !ok && c < candidates.length; c++) {
      if (!fs.existsSync(candidates[c])) continue;
      ok = await verifiedCopy(candidates[c], item, dest);
      if (ok) console.log('    copied from ' + candidates[c]);
    }
    if (!ok && online) {
      console.log('    downloading ' + item.url);
      var tmp = dest + '.download';
      try {
        await download(item.url, tmp);
        ok = await verifiedCopy(tmp, item, dest);
      } catch (e) { console.log('    ' + e.message); }
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    console.log('    ' + (ok ? 'OK' : 'MISSING'));
    if (!ok) missing.push(item);
  }
  if (missing.length) {
    console.log('\nMissing: ' + missing.map(function (m) { return m.name; }).join(', '));
    console.log('Run "node server/tools/fetch-vendor.js --online" once on a computer with internet, or copy server/vendor/ from another build computer (--from <folder>).');
    process.exit(1);
  }
  console.log('\nvendor/ is complete: the desktop build can run offline.');
}

main().catch(function (e) { console.error(e); process.exit(1); });
