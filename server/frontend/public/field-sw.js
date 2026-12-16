// Service worker of the MES app (registered by mes/field/fieldSync.ts, scope /mes/): keeps the app's files on the device
// so that field work (/mes/field) opens without a connection. Pages: from the network, else the cached index.html (the
// app then shows the offline field-work page). Built files (hashed names): from the cache, else the network. The API is
// never cached: offline work goes through the device's own queue in IndexedDB. Browsers run service workers only over
// HTTPS or on localhost, so phones need the farm's HTTPS certificate (SAD 13); the queue itself works over plain HTTP.
/* eslint-disable no-restricted-globals */
var CACHE = 'sf-mes-shell-v1';
var SCOPE = new URL(self.registration.scope).pathname; // /mes/

function precache() {
  return fetch(SCOPE + 'asset-manifest.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (m) {
    var files = Object.keys(m.files || {}).map(function (k) { return m.files[k]; })
      .filter(function (f) { return typeof f === 'string' && !/\.map$/.test(f) && !/LICENSE/.test(f); });
    files.push(SCOPE + 'index.html');
    return caches.open(CACHE).then(function (c) {
      return c.keys().then(function (keys) {
        var want = files.map(function (f) { return new URL(f, self.location.origin).href; });
        var have = keys.map(function (k) { return k.url; });
        // drop the files of earlier builds, fetch the missing ones (index.html every time)
        return Promise.all(keys.filter(function (k) { return want.indexOf(k.url) < 0; }).map(function (k) { return c.delete(k); }))
          .then(function () { return Promise.all(want.filter(function (u) { return have.indexOf(u) < 0 || /index\.html$/.test(u); }).map(function (u) { return c.add(new Request(u, { cache: 'no-store' })); })); });
      });
    });
  });
}

self.addEventListener('install', function (e) { e.waitUntil(precache().catch(function () {}).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.indexOf('/api/') === 0 || url.pathname.indexOf('/ws') === 0) return;
  if (req.mode === 'navigate') {
    if (url.pathname.indexOf(SCOPE) !== 0) return;
    e.respondWith(fetch(req).then(function (res) {
      if (res.ok) precache().catch(function () {}); // a new build: refresh the files in the background
      return res;
    }).catch(function () {
      return caches.match(SCOPE + 'index.html').then(function (r) { return r || Response.error(); });
    }));
    return;
  }
  if (url.pathname.indexOf(SCOPE) !== 0) return;
  e.respondWith(caches.match(req).then(function (hit) {
    return hit || fetch(req).then(function (res) {
      if (res.ok && /\/static\//.test(url.pathname)) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return res;
    });
  }));
});
