/* Start-up, navigation and the "is my data safe?" badge. */
(function () {
  'use strict';
  var FP = window.FP, ui = FP.ui, h = ui.h, add = ui.add, fmt = ui.fmt, store = FP.store, drive = FP.drive, views = FP.views;

  var TABS = [['overview', 'Overview'], ['income', 'Income'], ['expenses', 'Expenses'], ['yields', 'Yields']];
  var saveFailed = false;
  var ready = false;

  /* ---- badge ---- */
  var ICONS = {
    ok: 'M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18Zm2-5 2 2 4-4',
    busy: 'M20 11a8 8 0 0 0-14.5-3.5L4 9m0-5v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15m0 5v-5h-5',
    warn: 'M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.1 9.6 4.2 4.2 0 0 0 7 18Zm5-7v3m0 2.2v.1',
    bad: 'M12 4 2.5 20h19L12 4Zm0 6v5m0 2.3v.1'
  };
  function badgeState() {
    if (saveFailed) return { cls: 'bad', icon: 'bad', text: 'Not saved' };
    var s = drive.status.state;
    if (s === 'saved') return { cls: 'ok', icon: 'ok', text: drive.statusText() };
    if (s === 'backing') return { cls: 'busy', icon: 'busy', text: drive.statusText() };
    if (s === 'error') return { cls: 'bad', icon: 'bad', text: drive.statusText() };
    return { cls: 'warn', icon: 'warn', text: drive.statusText() };
  }
  function paintBadge(el) {
    var b = badgeState();
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(ns, 'path'); path.setAttribute('d', ICONS[b.icon]); svg.appendChild(path);
    el.className = 'badge ' + b.cls;
    el.textContent = '';
    add(el, [svg, h('span', {}, b.text)]);
    el.title = b.text;
  }
  function paintBadges() { document.querySelectorAll('.badge').forEach(paintBadge); }
  FP.badge = function () {
    var el = h('button', { type: 'button', onclick: details });
    paintBadge(el);
    return el;
  };

  function details() {
    if (document.querySelector('dialog[data-details]')) return;
    var d = ui.dialog('Is my data safe?', function (body, close) {
      var c = drive.cfg;
      var line = saveFailed ? 'The last change could not be saved. Download a backup file now.'
        : drive.status.state === 'saved' ? 'Yes. It is saved on this computer and in Google Drive.'
          : drive.configured() ? 'It is saved on this computer. ' + (drive.status.detail || 'Google Drive has not caught up yet.')
            : 'It is saved on this computer only. Connect Google Drive so a lost or broken computer does not lose it.';
      add(body, [
        h('p', {}, line),
        h('dl', { class: 'facts' },
          h('dt', {}, 'Last change'), h('dd', {}, fmt.when(store.savedAt)),
          h('dt', {}, 'Last Drive backup'), h('dd', {}, fmt.when(c.lastBackup)),
          h('dt', {}, 'Last backup file'), h('dd', {}, fmt.when(localStorage.getItem('farmpro.lastDownload'))),
          h('dt', {}, 'Folder'), h('dd', {}, c.folderPath || 'None chosen'),
          h('dt', {}, 'Account'), h('dd', {}, c.email || 'Not connected')),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn', onclick: views.downloadBackup }, 'Download backup (JSON)'),
          drive.configured()
            ? h('button', { type: 'button', class: 'btn primary', onclick: function () { close(); drive.backupNowDialog(); } }, 'Back up now')
            : h('button', { type: 'button', class: 'btn primary', onclick: function () { close(); location.hash = '#settings'; } }, 'Set up Google Drive'))
      ]);
    });
    d.el.setAttribute('data-details', '');
  }

  /* ---- frame ---- */
  function route() {
    var r = location.hash.slice(1);
    return r === 'settings' || TABS.some(function (x) { return x[0] === r; }) ? r : 'overview';
  }

  function gear() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M9.96 4.89L10.26 2.15L13.74 2.15L14.04 4.89L15.59 5.53L17.74 3.81L20.19 6.26L18.47 8.41L19.11 9.96L21.85 10.26L21.85 13.74L19.11 14.04L18.47 15.59L20.19 17.74L17.74 20.19L15.59 18.47L14.04 19.11L13.74 21.85L10.26 21.85L9.96 19.11L8.41 18.47L6.26 20.19L3.81 17.74L5.53 15.59L4.89 14.04L2.15 13.74L2.15 10.26L4.89 9.96L5.53 8.41L3.81 6.26L6.26 3.81L8.41 5.53ZM12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z');
    svg.appendChild(path);
    return h('a', { class: 'gear', href: '#settings', 'aria-label': 'Settings', title: 'Settings' }, svg);
  }

  function render() {
    if (!ready || views.deferRender()) return;
    var r = route();
    var focusId = document.activeElement && document.activeElement.id;
    var yearBox = document.getElementById('year');
    yearBox.textContent = '';
    views.yearList().forEach(function (y) { yearBox.appendChild(h('option', { value: y }, y)); });
    yearBox.value = views.year();
    document.getElementById('farm').textContent = FP.setting(store.data, 'farmName', '') || 'Farm Pro';
    document.querySelectorAll('nav.tabs a, a.gear').forEach(function (a) {
      if (a.getAttribute('href') === '#' + r) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    var main = document.getElementById('main');
    main.textContent = '';
    views[r](main);
    if (focusId) {
      var again = document.getElementById(focusId);
      if (again && again !== document.activeElement) again.focus();
    }
  }
  FP.render = render;

  function frame() {
    var app = document.getElementById('app');
    app.textContent = '';
    add(app, [
      h('div', { class: 'side' },
        h('header', { class: 'top' },
          gear(),
          h('a', { class: 'brand', href: '#overview', id: 'farm' }, 'Farm Pro'),
          h('label', { class: 'year' }, h('span', { class: 'sr' }, 'Year'),
            h('select', { id: 'year', onchange: function (e) { views.setYear(Number(e.target.value)); } })),
          FP.badge()),
        h('nav', { class: 'tabs', 'aria-label': 'Sections' }, TABS.map(function (x) { return h('a', { href: '#' + x[0] }, x[1]); }))),
      h('main', { id: 'main' })
    ]);
  }

  function loading(on) {
    var el = document.getElementById('loading');
    if (el) el.hidden = !on;
  }

  function boot() {
    store.who = localStorage.getItem('farmpro.me') || '';
    store.init().then(function () {
      frame();
      ready = true;
      store.onChange(function () { saveFailed = false; render(); paintBadges(); });
      store.onError(function () {
        saveFailed = true; paintBadges();
        ui.toast('Not saved. Download a backup file now, from Settings.', true);
      });
      drive.onStatus(function () {
        paintBadges();
        if (route() === 'settings' && !(document.activeElement && document.activeElement.matches('main input'))) render();
      });
      window.addEventListener('hashchange', function () { render(); window.scrollTo(0, 0); });
      render();

      /* An empty computer with Drive set up loads first, so nobody types into an empty app. */
      var wait = !store.hasRecords() && drive.configured();
      if (wait) loading(true);
      var started = drive.startup();
      if (wait) {
        var limit = new Promise(function (resolve) { setTimeout(resolve, 60000); });
        document.getElementById('skip').onclick = function () { loading(false); };
        Promise.race([started, limit]).then(function () { loading(false); });
      }
    }, function () {
      loading(false);
      document.getElementById('app').textContent = 'Farm Pro could not open its records. Close other Farm Pro tabs and reload.';
    });

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  }

  boot();
})();
