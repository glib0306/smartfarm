// Licence inventory of everything the SmartFarm installers redistribute (SAD section 4.2, roadmap R1).
//   node server/tools/licenses.js [--check]
// Writes server/licenses/inventory.json (component, version, licence, where it is used, where the licence text came from)
// and server/licenses/THIRD-PARTY-NOTICES.txt (the licence texts). The desktop build runs it and ships the notices with
// every app and with the farm server. --check only reports, and exits with 1 when a component has no licence text or a
// licence that is not on the list of reviewed licences below.
//
// What is covered:
// - npm packages: the farm server's runtime packages and the packages bundled into the four front ends, with their
//   dependencies (the closure from node_modules, read from each package.json and its LICENSE file);
// - the bundled runtimes: Node.js (node.exe), Python 3.7 (embeddable), numpy, PyTorch, typing_extensions, Electron and Chromium;
// - NSIS, whose installer stub is part of every installer.
// Not redistributed, so only listed: the local language model, which the farm installs itself with Ollama.
var fs = require('fs');
var path = require('path');

var root = path.join(__dirname, '..', '..');
var srv = path.join(root, 'server');
var OUT = path.join(srv, 'licenses');

var SERVER_PACKAGES = ['express', 'cors', 'mysql', 'ws'];
// the packages the front ends import (server/frontend/src, erp/, mes/, cps/); webpack bundles them with their dependencies
var FRONTEND_PACKAGES = ['react', 'react-dom', '@mui/material', '@emotion/react', '@emotion/styled', 'react-router-dom', 'recharts', 'leaflet',
  'react-leaflet', '@react-leaflet/core', 'three', '@babel/runtime'];
// licences that have been reviewed for this use; anything else is reported by --check
var REVIEWED = {
  'MIT': 'permissive', 'ISC': 'permissive', 'BSD-2-Clause': 'permissive', 'BSD-3-Clause': 'permissive', 'Apache-2.0': 'permissive',
  'PSF-2.0': 'permissive', 'Zlib': 'permissive',
  'Hippocratic-2.1': 'NOT open source: use restricted by human-rights terms (react-leaflet); see the SAD, section 4.2'
};

var MIT = ['(The MIT License)', '', 'Copyright (c) <holder>', '',
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the',
  '"Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish,',
  'distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to',
  'the following conditions:', '',
  'The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.', '',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF',
  'MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY',
  'CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE',
  'SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.'].join('\n');

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function licenceOf(pj) {
  if (typeof pj.license === 'string') return pj.license;
  if (pj.license && pj.license.type) return pj.license.type;
  if (Array.isArray(pj.licenses)) return pj.licenses.map(function (l) { return l.type || l; }).join(' OR ');
  return 'UNKNOWN';
}
function licenceFile(dir) {
  var f = fs.readdirSync(dir).filter(function (n) { return /^(licen[cs]e|copying)(\.|$|-)/i.test(n); }).sort()[0];
  return f ? path.join(dir, f) : null;
}

/** the package names with their dependencies (and installed peer dependencies), as installed in node_modules */
function closure(names) {
  var seen = {};
  (function add(list) {
    list.forEach(function (n) {
      if (seen[n]) return;
      var dir = path.join(root, 'node_modules', n);
      if (!fs.existsSync(path.join(dir, 'package.json'))) return;
      seen[n] = true;
      var pj = readJson(path.join(dir, 'package.json'));
      var peers = Object.keys(pj.peerDependencies || {}).filter(function (p) { return fs.existsSync(path.join(root, 'node_modules', p, 'package.json')); });
      add(Object.keys(pj.dependencies || {}).concat(peers));
    });
  })(names);
  return Object.keys(seen).sort();
}

function npmComponents() {
  var where = {};
  closure(SERVER_PACKAGES).forEach(function (n) { where[n] = ['farm server']; });
  closure(FRONTEND_PACKAGES).forEach(function (n) { (where[n] = where[n] || []).push('front ends'); });
  return Object.keys(where).sort().map(function (n) {
    var dir = path.join(root, 'node_modules', n);
    var pj = readJson(path.join(dir, 'package.json'));
    var file = licenceFile(dir);
    var c = { name: n, version: pj.version, licence: licenceOf(pj), kind: 'npm package', used_in: where[n].join(', '),
      homepage: pj.homepage || (pj.repository && (pj.repository.url || pj.repository)) || null,
      text_from: file ? path.relative(root, file).replace(/\\/g, '/') : null, text: file ? fs.readFileSync(file, 'utf8') : null };
    // a package without a licence file that declares MIT: the standard MIT text with the author named in its package.json
    if (!c.text && c.licence === 'MIT' && pj.author) {
      var who = typeof pj.author === 'string' ? pj.author : [pj.author.name, pj.author.email ? '<' + pj.author.email + '>' : ''].join(' ').trim();
      c.text = MIT.replace('<holder>', who);
      c.text_from = 'standard MIT text; copyright holder from node_modules/' + n + '/package.json (the package has no licence file)';
    }
    return c;
  });
}

// the bundled runtimes: licence texts from the pinned vendor files or from the staged build (server/dist/stage)
function runtimeComponents() {
  var stage = path.join(srv, 'dist', 'stage');
  var site = path.join(stage, 'farm-server', 'resources', 'python', 'Lib', 'site-packages');
  function from(p) { return fs.existsSync(p) ? { text_from: path.relative(root, p).replace(/\\/g, '/'), text: fs.readFileSync(p, 'utf8') } : { text_from: null, text: null }; }
  function wheel(dist, name, version, licence, extra) {
    var c = Object.assign({ name: name, version: version, licence: licence, kind: 'Python package', used_in: 'farm server (trained yield models)' },
      from(path.join(site, dist, extra || 'LICENSE')));
    if (!c.text) c = Object.assign(c, from(path.join(site, dist, 'LICENSE.txt')));
    return c;
  }
  var electron = fs.existsSync(path.join(stage, 'erp')) ? path.join(stage, 'erp') : null;
  return [
    Object.assign({ name: 'Node.js', version: '12.22.12', licence: 'MIT (and the licences of the libraries built into node.exe)', kind: 'runtime', used_in: 'farm server' },
      from(path.join(srv, 'vendor', 'node-v12.22.12-LICENSE'))),
    Object.assign({ name: 'Python (embeddable)', version: '3.7.9', licence: 'PSF-2.0', kind: 'runtime', used_in: 'farm server (analytics)' },
      from(path.join(stage, 'farm-server', 'resources', 'python', 'LICENSE.txt'))),
    wheel('numpy-1.21.6.dist-info', 'numpy', '1.21.6', 'BSD-3-Clause', 'LICENSE.txt'),
    wheel('torch-1.13.1+cpu.dist-info', 'PyTorch (CPU)', '1.13.1', 'BSD-3-Clause'),
    wheel('typing_extensions-4.7.1.dist-info', 'typing_extensions', '4.7.1', 'PSF-2.0'),
    Object.assign({ name: 'Electron', version: '22.3.27', licence: 'MIT', kind: 'runtime', used_in: 'the four desktop apps' },
      electron ? from(path.join(electron, 'LICENSE.electron.txt')) : { text_from: null, text: null }),
    { name: 'Chromium (in Electron)', version: '108', licence: 'BSD-3-Clause and the licences listed in LICENSES.chromium.html', kind: 'runtime',
      used_in: 'the four desktop apps', text_from: electron ? path.relative(root, path.join(electron, 'LICENSES.chromium.html')).replace(/\\/g, '/') : null,
      text: electron ? 'The licences of Chromium and its components are in LICENSES.chromium.html next to each SmartFarm app (shipped by Electron).' : null },
    Object.assign({ name: 'NSIS (installer stub)', version: '3.04', licence: 'Zlib', kind: 'installer', used_in: 'the four installers' },
      from(path.join(srv, 'dist', 'tools', 'nsis-3.0.4.1', 'COPYING')))
  ];
}

// installed by the farm itself, not shipped: listed so that its terms are checked before use
var NOT_SHIPPED = [
  { name: 'qwen2.5:3b (local language model, through Ollama)', version: '-', licence: 'Qwen Research License (non-commercial use only)',
    kind: 'model, not shipped', used_in: 'optional CPS model-analysis notes (sys_settings ai.model)',
    note: 'The farm installs it with "ollama pull". Its licence allows research and evaluation only; commercial use needs a licence from Alibaba Cloud ' +
      '(ollama show qwen2.5:3b --license). Choose a model with a licence that fits the use in ai.model.' }
];

function main() {
  var check = process.argv.indexOf('--check') >= 0;
  var list = runtimeComponents().concat(npmComponents());
  var problems = [];
  list.forEach(function (c) {
    var base = String(c.licence).split(' ')[0];
    if (!c.text) problems.push(c.name + ' ' + c.version + ': no licence text found' + (c.kind === 'npm package' ? ' (package.json declares ' + c.licence + ')' : ''));
    if (c.kind === 'npm package' && !REVIEWED[c.licence]) problems.push(c.name + ' ' + c.version + ': licence ' + c.licence + ' not reviewed');
    if (REVIEWED[base] && /^NOT/.test(REVIEWED[base])) problems.push(c.name + ' ' + c.version + ': ' + REVIEWED[base]);
  });
  var byLicence = {};
  list.forEach(function (c) { var k = String(c.licence).split(' (')[0]; byLicence[k] = (byLicence[k] || 0) + 1; });
  if (!check) {
    if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);
    var inventory = { generated: new Date().toISOString().slice(0, 10), components: list.map(function (c) {
      var o = Object.assign({}, c); delete o.text; return o; }).concat(NOT_SHIPPED), by_licence: byLicence, notes: problems };
    fs.writeFileSync(path.join(OUT, 'inventory.json'), JSON.stringify(inventory, null, 1) + '\n');
    var txt = ['SmartFarm IIMS - third-party notices', '',
      'SmartFarm IIMS ships the components below. Each is used under its own licence, whose text follows.',
      'Generated by server/tools/licenses.js from the installed packages; the list with versions is in inventory.json.', '',
      'Components (' + list.length + '):'];
    list.forEach(function (c) { txt.push('  ' + c.name + ' ' + c.version + '  -  ' + c.licence + '  (' + c.used_in + ')'); });
    txt.push('', 'Not shipped (installed by the farm itself):');
    NOT_SHIPPED.forEach(function (c) { txt.push('  ' + c.name + '  -  ' + c.licence, '    ' + c.note); });
    list.forEach(function (c) {
      txt.push('', '='.repeat(100), c.name + ' ' + c.version + '  -  ' + c.licence, '='.repeat(100), '');
      txt.push(c.text ? c.text.replace(/\r\n/g, '\n').trim() : 'No licence text was found in the package; its package.json declares ' + c.licence + '. ' +
        'The standard ' + c.licence + ' licence text applies, with the copyright of the package authors (' + (c.homepage || 'see the npm registry') + ').');
    });
    fs.writeFileSync(path.join(OUT, 'THIRD-PARTY-NOTICES.txt'), txt.join('\n') + '\n');
  }
  console.log(JSON.stringify({ ok: true, components: list.length, by_licence: byLicence, problems: problems, written: !check }));
  if (check && problems.length) process.exitCode = 1;
}

main();
