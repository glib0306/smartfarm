// Scans server/backend for SQL writes (INSERT / REPLACE / UPDATE / DELETE) and reports which module writes which table.
// Used by ownership_test.js; node server/tests/ownership_scan.js prints the inventory.
// Modules: erp, mes, cps, hardware (hardware/ and routes/hardware.js), backup (backup/, routes/backup.js, cli/backup-cli.js),
// platform (core/, the server console routes, the app itself).
var fs = require('fs');
var path = require('path');

var ROOT = path.join(__dirname, '..', 'backend');

function walk(d, out) {
  fs.readdirSync(d).forEach(function (f) {
    var p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p, out); else if (/\.js$/.test(f)) out.push(p);
  });
  return out;
}
function rel(file) { return path.relative(ROOT, file).split(path.sep).join('/'); }
function moduleOf(file) {
  var r = rel(file);
  var top = r.split('/')[0];
  if (r === 'routes/hardware.js') return 'hardware';
  if (r === 'routes/backup.js' || r === 'cli/backup-cli.js') return 'backup';
  if (['erp', 'mes', 'cps', 'hardware', 'backup'].indexOf(top) >= 0) return top;
  return 'platform';
}

var WRITE = /\b(INSERT\s+(?:IGNORE\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+(?:\w+\s+)?FROM)\s+`?([a-z_][a-z0-9_]*)`?/g;

/** [{ table, module, file }] for every SQL write in the server code */
function scan() {
  var out = [];
  walk(ROOT, []).forEach(function (f) {
    var src = fs.readFileSync(f, 'utf8');
    var mod = moduleOf(f);
    var m;
    WRITE.lastIndex = 0;
    while ((m = WRITE.exec(src))) {
      var t = m[2].toLowerCase();
      if (['set', 'ignore', 'into'].indexOf(t) >= 0) continue;
      if (/KEY\s+$/i.test(src.slice(Math.max(0, m.index - 12), m.index))) continue; // ON DUPLICATE KEY UPDATE <column>
      out.push({ table: t, module: mod, file: rel(f) });
    }
    // registers mounted with registers.router(): every `table: 'x'` entry is written through the generic CRUD
    if (src.indexOf('registers.router(') >= 0) {
      var R = /\btable:\s*'([a-z_][a-z0-9_]*)'/g;
      while ((m = R.exec(src))) out.push({ table: m[1], module: mod, file: rel(f) });
    }
    // writes through a table name held in a variable are declared in a comment: "// writes: a, b"
    var D = /\/\/\s*writes:\s*([a-z0-9_, ]+)/g;
    while ((m = D.exec(src))) m[1].split(',').forEach(function (t) { t = t.trim(); if (t) out.push({ table: t, module: mod, file: rel(f) }); });
  });
  return out;
}

var READ = /\b(?:FROM|JOIN)\s+`?([a-z_][a-z0-9_]*)`?/g;

/** [{ table, module, file }] for every SQL read (FROM / JOIN <table>) in the server code */
function reads() {
  var out = [];
  walk(ROOT, []).forEach(function (f) {
    var src = fs.readFileSync(f, 'utf8');
    var mod = moduleOf(f);
    var m;
    READ.lastIndex = 0;
    while ((m = READ.exec(src))) out.push({ table: m[1], module: mod, file: rel(f) });
  });
  return out;
}

module.exports = { scan: scan, reads: reads, moduleOf: moduleOf };

if (require.main === module) {
  var by = {};
  scan().forEach(function (w) { (by[w.table] = by[w.table] || {}); (by[w.table][w.module] = by[w.table][w.module] || {})[w.file] = true; });
  Object.keys(by).sort().forEach(function (t) {
    console.log(t + ': ' + Object.keys(by[t]).sort().map(function (m) { return m + ' (' + Object.keys(by[t][m]).join(', ') + ')'; }).join(' | '));
  });
}
