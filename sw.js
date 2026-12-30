/* Network first, falling back to the saved copy when offline or slow. Google requests are left alone. */
var CACHE = 'farmpro-v2';
var FILES = ['./', 'index.html', 'css/app.css', 'js/config.js', 'js/core.js', 'js/xls.js', 'js/import.js', 'js/store.js', 'js/ui.js', 'js/drive.js',
  'js/drive-ui.js', 'js/forms.js', 'js/views.js', 'js/report.js', 'js/app.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-180.png',
  'icons/icon-512.png', 'fonts/barlow-400.woff2', 'fonts/barlow-500.woff2', 'fonts/barlow-600.woff2',
  'fonts/barlow-sc-600.woff2', 'fonts/barlow-sc-700.woff2'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(function (cache) {
    var network = fetch(req, { cache: 'no-cache' }).then(function (res) {
      if (res.ok) cache.put(req, res.clone());
      return res;
    });
    var saved = function () { return cache.match(req, { ignoreSearch: true }); };
    var slow = new Promise(function (resolve) { setTimeout(resolve, 4000); }).then(saved)
      .then(function (hit) { return hit || network; });
    return Promise.race([network, slow]).catch(function () {
      return saved().then(function (hit) { return hit || Response.error(); });
    });
  }));
});
