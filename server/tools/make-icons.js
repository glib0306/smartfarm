// Draws the icons of the four desktop apps from server/desktop/static/icon.svg: the SmartFarm leaf in each app's accent
// colour (the colours of the web apps' themes) with the app's letter. Writes server/desktop/static/icons/<app>.svg, .png
// (256 px, the window icon) and .ico (16-256 px, the program and installer icon).
//   node_modules/.bin/electron server/tools/make-icons.js
// Run it again only when icon.svg or the colours change; the icons are kept in the repository.
'use strict';
var fs = require('fs');
var path = require('path');
var electron = require('electron');

var dir = path.join(__dirname, '..', 'desktop', 'static');
var out = path.join(dir, 'icons');
var APPS = {
  erp: { letter: 'E', hi: '#3b82f6', dk: '#1d4ed8' },
  mes: { letter: 'M', hi: '#2fbf5b', dk: '#1a8641' },
  cps: { letter: 'C', hi: '#8b5cf6', dk: '#6d28d9' },
  server: { letter: 'S', hi: '#14b8a6', dk: '#0f766e' }
};
var SIZES = [16, 24, 32, 48, 64, 128, 256];

function svgFor(a) {
  var base = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
  var s = base.replace('stop-color="#2f7d50"', 'stop-color="' + a.hi + '"').replace('stop-color="#1f5f3a"', 'stop-color="' + a.dk + '"')
    .replace('stroke="#2f7d50"', 'stroke="' + a.dk + '"');
  var badge = '<circle cx="200" cy="200" r="50" fill="#ffffff" stroke="' + a.dk + '" stroke-width="8"/>' +
    '<text x="200" y="200" dy="0.36em" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="700" font-size="64" fill="' + a.dk + '">' + a.letter + '</text>';
  return s.replace('</svg>', badge + '</svg>');
}

/** an .ico file of PNG images (Windows Vista and later) */
function ico(pngs) {
  var head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  var offset = head.length;
  pngs.forEach(function (p, i) {
    var e = 6 + 16 * i;
    head.writeUInt8(p.size >= 256 ? 0 : p.size, e); head.writeUInt8(p.size >= 256 ? 0 : p.size, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3); head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(p.data.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += p.data.length;
  });
  return Buffer.concat([head].concat(pngs.map(function (p) { return p.data; })));
}

electron.app.disableHardwareAcceleration();
electron.app.whenReady().then(async function () {
  fs.mkdirSync(out, { recursive: true });
  var win = new electron.BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, useContentSize: true,
    webPreferences: { offscreen: true } });
  for (var k of Object.keys(APPS)) {
    var svg = svgFor(APPS[k]);
    fs.writeFileSync(path.join(out, k + '.svg'), svg);
    var html = '<html><body style="margin:0;background:transparent;overflow:hidden">' + svg.replace('<svg ', '<svg width="256" height="256" ') + '</body></html>';
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise(function (r) { setTimeout(r, 400); });
    var img = await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
    if (img.getSize().width !== 256) img = img.resize({ width: 256, height: 256, quality: 'best' });
    fs.writeFileSync(path.join(out, k + '.png'), img.toPNG());
    var pngs = SIZES.map(function (n) { return { size: n, data: (n === 256 ? img : img.resize({ width: n, height: n, quality: 'best' })).toPNG() }; });
    fs.writeFileSync(path.join(out, k + '.ico'), ico(pngs));
    console.log(k + ': icons/' + k + '.png, .ico (' + SIZES.join(', ') + ' px)');
  }
  electron.app.quit();
});
