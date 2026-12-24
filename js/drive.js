/* Google Drive backup and sync (website mode). Screens for it are in drive-ui.js. */
(function () {
  'use strict';
  var FP = window.FP, store = FP.store;

  var APPNAME = 'Farm Pro';
  var SCOPE = 'https://www.googleapis.com/auth/drive';
  var API = 'https://www.googleapis.com/drive/v3';
  var UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  var FOLDER_MIME = 'application/vnd.google-apps.folder';
  var AUTO_DELAY = 60 * 1000;          // back up one minute after the last change
  var CHECK_EVERY = 10 * 60 * 1000;    // look for backups made on other computers
  var LS = 'farmpro.drive';
  var GIS = 'https://accounts.google.com/gsi/client';

  /* ---- settings that stay on this computer ---- */
  var cfg = {};
  function reload() {
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem(LS) || '{}'); } catch (e) { /* start fresh */ }
    Object.keys(cfg).forEach(function (k) { delete cfg[k]; });
    Object.assign(cfg, { auto: true, loadOnOpen: true, keepDaily: 14 }, saved);
  }
  function save() { localStorage.setItem(LS, JSON.stringify(cfg)); }
  reload();

  /* ---- status ---- */
  var status = { state: 'local', detail: '' };
  var statusFns = [], noticeFns = [], signinFns = [];
  function setStatus(state, detail) {
    status.state = state; status.detail = detail || '';
    statusFns.forEach(function (f) { f(status); });
  }
  function tell(text) { noticeFns.forEach(function (f) { f(text); }); }

  var TEXT = {
    local: 'This computer only', soon: 'Backing up soon', backing: 'Backing up…',
    saved: 'Backed up', paused: 'Backup paused', offline: 'Offline, will back up', error: 'Backup problem'
  };
  function statusText() { return TEXT[status.state]; }

  function problem(message, code) { var e = new Error(message); e.code = code; return e; }

  function clientId() { return (cfg.clientId || (FP.CONFIG && FP.CONFIG.googleClientId) || '').trim(); }
  function available() { return /^https?:$/.test(location.protocol); }
  function configured() { return available() && !!clientId() && !!cfg.folderId; }

  /* ---- sign-in (Google Identity Services token client) ---- */
  var gisPromise = null, tokenClient = null, tokenClientFor = '', waiters = [], waitTimer = null;

  function gisReady() { return !!(window.google && google.accounts && google.accounts.oauth2); }
  function loadGis() {
    if (gisReady()) return Promise.resolve();
    if (gisPromise) return gisPromise;
    gisPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = GIS; s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () {
        gisPromise = null; s.remove();
        reject(problem('Google sign-in could not be reached. Check the internet connection.', 'offline'));
      };
      document.head.appendChild(s);
    });
    return gisPromise;
  }

  function tokenValid() { return !!cfg.token && Date.now() < (cfg.tokenExp || 0) - 60000; }
  function forgetToken() { delete cfg.token; delete cfg.tokenExp; save(); }

  function settle(err, token) {
    clearTimeout(waitTimer);
    var list = waiters; waiters = [];
    list.forEach(function (w) { if (err) w.reject(err); else w.resolve(token); });
  }

  function makeClient() {
    if (tokenClient && tokenClientFor === clientId()) return;
    tokenClientFor = clientId();
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: tokenClientFor, scope: SCOPE, login_hint: cfg.email || undefined,
      callback: function (r) {
        if (r.error) return settle(problem('Google did not allow the sign-in.', 'connect'));
        cfg.token = r.access_token;
        cfg.tokenExp = Date.now() + (+r.expires_in || 3600) * 1000;
        save();
        settle(null, cfg.token);
      },
      error_callback: function (e) {
        settle(problem(e && e.type === 'popup_failed_to_open'
          ? 'The browser blocked the Google sign-in window.' : 'Google sign-in was closed.', 'connect'));
      }
    });
  }

  function ask(fromClick) {
    return new Promise(function (resolve, reject) {
      waiters.push({ resolve: resolve, reject: reject });
      if (waiters.length > 1 && !fromClick) return;
      try {
        makeClient();
        clearTimeout(waitTimer);
        waitTimer = setTimeout(function () {
          settle(problem('Google sign-in did not finish.', 'connect'));
        }, fromClick ? 120000 : 15000);
        tokenClient.requestAccessToken({ prompt: '' });
      } catch (e) {
        settle(problem('Google sign-in could not start. Check the Client ID.', 'connect'));
      }
    });
  }

  /* With fromClick the request is made at once, so the browser allows the pop-up. */
  function requestToken(fromClick) {
    if (tokenValid()) return Promise.resolve(cfg.token);
    if (!clientId()) return Promise.reject(problem('Add the Google Client ID first.', 'setup'));
    if (gisReady()) return ask(fromClick);
    return loadGis().then(function () { return ask(fromClick); });
  }

  /* ---- Drive REST ---- */
  function api(url, opts) {
    if (!tokenValid()) return Promise.reject(problem('Sign in to Google Drive again.', 'connect'));
    opts = opts || {};
    opts.headers = Object.assign({ Authorization: 'Bearer ' + cfg.token }, opts.headers || {});
    return fetch(url, opts).then(function (res) {
      if (res.ok) return res;
      if (res.status === 401) { forgetToken(); throw problem('Sign in to Google Drive again.', 'connect'); }
      return res.json().catch(function () { return {}; }).then(function (body) {
        var reason = body && body.error && body.error.errors && body.error.errors[0] && body.error.errors[0].reason;
        if (reason === 'storageQuotaExceeded') throw problem('Your Google Drive is full.', 'error');
        if (reason === 'accessNotConfigured') {
          throw problem('The Google Drive API is not turned on for this Client ID. See the set-up steps in Settings.', 'error');
        }
        if (res.status === 403) throw problem('Google Drive refused. Check that this account can edit the folder.', 'error');
        if (res.status === 404) throw problem('The backup folder or file is not there any more. Choose the folder again.', 'error');
        throw problem('Google Drive did not answer properly. It tries again after the next change.', 'error');
      });
    }, function () {
      throw problem('No internet connection to Google Drive.', 'offline');
    });
  }
  function getJSON(url, opts) { return api(url, opts).then(function (r) { return r.json(); }); }

  function listFiles(q, fields, orderBy) {
    var out = [];
    function page(token) {
      var url = API + '/files?q=' + encodeURIComponent(q) +
        '&fields=' + encodeURIComponent('nextPageToken,files(' + fields + ')') +
        (orderBy ? '&orderBy=' + encodeURIComponent(orderBy) : '') +
        '&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true' +
        (token ? '&pageToken=' + encodeURIComponent(token) : '');
      return getJSON(url).then(function (r) {
        out = out.concat(r.files || []);
        return r.nextPageToken ? page(r.nextPageToken) : out;
      });
    }
    return page('');
  }

  var BACKUP_FIELDS = 'id,name,modifiedTime,size,appProperties,parents,webViewLink';
  function tagged(kind) { return "appProperties has { key='farmpro' and value='" + kind + "' } and trashed=false"; }
  function quote(s) { return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"; }
  function findBackups(kind, folderId) {
    return listFiles(quote(folderId || cfg.folderId) + ' in parents and ' + tagged(kind), BACKUP_FIELDS, 'modifiedTime desc');
  }

  function download(id) {
    return api(API + '/files/' + encodeURIComponent(id) + '?alt=media&supportsAllDrives=true')
      .then(function (r) { return r.arrayBuffer(); });
  }

  function upload(bytes, opts) {
    var meta = opts.fileId ? { appProperties: opts.props }
      : { name: opts.name, parents: [cfg.folderId], mimeType: 'application/gzip', appProperties: opts.props };
    var boundary = 'farmpro' + Math.random().toString(36).slice(2);
    var body = new Blob(['--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(meta) + '\r\n--' + boundary + '\r\nContent-Type: application/gzip\r\n\r\n',
      bytes, '\r\n--' + boundary + '--']);
    return getJSON(UPLOAD + '/files' + (opts.fileId ? '/' + encodeURIComponent(opts.fileId) : '') +
      '?uploadType=multipart&fields=id,name,modifiedTime,size,webViewLink&supportsAllDrives=true', {
      method: opts.fileId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
      body: body
    });
  }

  function deviceName() {
    var ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/Android/.test(ua)) return 'Android';
    if (/Windows/.test(ua)) return 'Windows PC';
    if (/Macintosh/.test(ua)) return 'Mac';
    return 'Computer';
  }
  function farmName() { return String(FP.setting(store.data, 'farmName', '') || 'My farm').slice(0, 40); }
  function mainName() { return APPNAME + ' backup - ' + farmName() + '.json.gz'; }
  function props(kind, extra) {
    return Object.assign({ farmpro: kind, savedAt: store.savedAt || '', device: deviceName(), name: farmName() }, extra || {});
  }
  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /* ---- sync ---- */
  var chain = Promise.resolve();
  function lock(fn) {
    var run = function () {
      reload();
      return navigator.locks ? navigator.locks.request('farmpro-drive', fn) : fn();
    };
    var p = chain.then(run);
    chain = p.catch(function () {});
    return p;
  }

  /* An erase also counts: it has to reach the other computers. */
  function hasData() { return store.hasRecords() || !!store.data.replacedAt; }
  function localChanged() { return hasData() && store.savedAt !== cfg.lastLocal; }

  function pull(remote) {
    return download(remote.id).then(FP.parseBackup).then(function (data) {
      return store.mergeRemote(data);
    }).then(function (res) {
      cfg.lastRemote = remote.modifiedTime;
      cfg.mainFileId = remote.id;
      save();
      res.from = remote.appProperties && remote.appProperties.device;
      res.when = remote.modifiedTime;
      return res;
    });
  }

  function announce(res) {
    if (!res.fromRemote) return;
    var when = new Date(res.when).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    var from = res.from ? ' on ' + res.from : '';
    if (res.mode === 'remote') {
      tell('The records were replaced' + from + '. This computer now has the version saved ' + when + '.');
    } else {
      tell('Combined with the backup saved ' + when + from + ': ' + res.fromRemote +
        (res.fromRemote === 1 ? ' record' : ' records') + ' with changes from the other computer. Nothing was lost.');
    }
  }

  /* Upload, but never over changes this computer has not seen. */
  function push() {
    var savedAt = '', payload = null;
    function round(n) {
      return findBackups('main').then(function (list) {
        var found = list[0];
        var first = found && found.modifiedTime !== cfg.lastRemote ? pull(found).then(announce) : Promise.resolve();
        return first.then(function () {
          savedAt = store.savedAt;
          return store.gzipBackup();
        }).then(function (bytes) {
          payload = bytes;
          return upload(bytes, found ? { fileId: found.id, props: props('main') } : { name: mainName(), props: props('main') });
        }).then(function (file) {
          cfg.lastRemote = file.modifiedTime;
          cfg.mainFileId = file.id;
          cfg.lastFile = { name: file.name, link: file.webViewLink, size: Number(file.size) || payload.length };
          save();
          return findBackups('main').then(function (after) {
            if (after[0] && after[0].modifiedTime !== file.modifiedTime && n < 2) return round(n + 1);
          });
        });
      });
    }
    setStatus('backing');
    return round(0).then(function () {
      cfg.lastLocal = savedAt;
      cfg.lastBackup = FP.nowISO();
      save();
      return dailyCopy(payload).catch(function () { /* tried again at the next backup */ });
    });
  }

  function dailyCopy(payload) {
    var day = today();
    if (cfg.lastDaily === day) return Promise.resolve();
    return findBackups('daily').then(function (list) {
      var has = list.some(function (f) { return f.appProperties && f.appProperties.day === day; });
      if (has) return null;
      return upload(payload, { name: APPNAME + ' backup - ' + farmName() + ' - ' + day + '.json.gz', props: props('daily', { day: day }) });
    }).then(function () {
      return findBackups('daily');
    }).then(function (list) {
      var keep = Math.max(1, Number(cfg.keepDaily) || 14);
      list.sort(function (a, b) { return String(b.appProperties.day).localeCompare(String(a.appProperties.day)); });
      var days = [];
      var old = list.filter(function (f) {
        if (days.indexOf(f.appProperties.day) < 0) days.push(f.appProperties.day);
        return days.indexOf(f.appProperties.day) >= keep;
      });
      return Promise.all(old.map(function (f) {
        return api(API + '/files/' + encodeURIComponent(f.id) + '?supportsAllDrives=true', { method: 'DELETE' })
          .catch(function () { /* someone else's file: their computer removes it */ });
      }));
    }).then(function () { cfg.lastDaily = day; save(); });
  }

  /* opts.upload false: only bring changes in. opts.force: upload even with nothing new (Back up now). */
  function doSync(opts) {
    if (!configured()) return Promise.resolve();
    if (!navigator.onLine) { setStatus('offline'); return Promise.resolve(); }
    var changed = localChanged();
    setStatus(changed ? 'backing' : status.state === 'saved' ? 'saved' : 'backing');
    return findBackups('main').then(function (list) {
      var remote = list[0];
      if (!remote) return opts.upload && hasData() ? push() : null;
      if (remote.modifiedTime !== cfg.lastRemote) {
        return pull(remote).then(function (res) {
          if (changed || res.mode === 'remote') announce(res);
          if (res.needsUpload) return opts.upload ? push() : null;
          cfg.lastLocal = res.savedAt; save();
          return opts.force && hasData() ? push() : null;
        });
      }
      return opts.upload && (changed || opts.force) && hasData() ? push() : null;
    }).then(function () {
      if (localChanged()) {
        if (cfg.auto) schedule(); else setStatus('paused', 'Automatic backup is off. Use Back up now.');
      } else setStatus('saved');
    });
  }

  function failed(e) {
    if (e.code === 'connect') { setStatus('paused', e.message); armFirstClick(); }
    else if (e.code === 'offline') setStatus('offline', e.message);
    else setStatus('error', e.message || 'Something went wrong while backing up.');
  }

  function sync() {
    if (!configured()) { setStatus('local'); return Promise.resolve(); }
    return lock(function () { return doSync({ upload: cfg.auto }); }).catch(failed);
  }

  /* interactive: called from a button, so a sign-in window may open and errors are reported. */
  function backupNow(interactive) {
    if (!configured()) {
      return interactive ? Promise.reject(problem('Connect Google Drive and choose a folder first.', 'setup')) : Promise.resolve();
    }
    if (!navigator.onLine) { setStatus('offline'); return Promise.resolve({ offline: true }); }
    clearTimeout(timer); timer = null;
    var token = interactive ? requestToken(true) : Promise.resolve();
    return token.then(function () {
      return lock(function () { return doSync({ upload: true, force: interactive }); });
    }).then(function () { return { offline: false }; }, function (e) {
      failed(e);
      if (interactive) throw e;
    });
  }

  /* ---- timing ---- */
  var timer = null;
  function schedule() {
    if (!configured()) { setStatus('local'); return; }
    if (!cfg.auto) { setStatus('paused', 'Automatic backup is off. Use Back up now.'); return; }
    if (!navigator.onLine) { setStatus('offline'); return; }
    setStatus('soon');
    clearTimeout(timer);
    timer = setTimeout(function () { timer = null; backupNow(false); }, AUTO_DELAY);
  }

  /* Browsers only allow the sign-in pop-up from a click, so wait for the next one. */
  var armed = false;
  function armFirstClick() {
    if (armed || !clientId()) return;
    armed = true;
    loadGis().then(function () {
      function go() {
        document.removeEventListener('pointerdown', go, true);
        document.removeEventListener('keydown', go, true);
        requestToken(true).then(function () {
          armed = false; sync();
        }, function () {
          armed = false; signinFns.forEach(function (f) { f(); });
        });
      }
      document.addEventListener('pointerdown', go, true);
      document.addEventListener('keydown', go, true);
    }, function () { armed = false; });
  }

  var started = false;
  function startup() {
    if (!available()) return Promise.resolve();
    if (!started) {
      started = true;
      store.onLocalChange(schedule);
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') { if (timer) backupNow(false); }
        else if (configured()) sync();
      });
      window.addEventListener('offline', function () { if (configured()) setStatus('offline'); });
      window.addEventListener('online', function () { setTimeout(sync, 3000); });
      setInterval(function () { if (document.visibilityState === 'visible' && configured()) sync(); }, CHECK_EVERY);
    }
    if (clientId()) loadGis().catch(function () {});
    if (!configured()) { setStatus('local'); return Promise.resolve(); }
    if (!navigator.onLine) { setStatus('offline'); return Promise.resolve(); }
    if (!cfg.loadOnOpen && !localChanged()) { setStatus('saved'); return Promise.resolve(); }
    setStatus('backing');
    return requestToken(false).then(sync, failed);
  }

  /* ---- account and folders ---- */
  function connect() {
    return requestToken(true).then(function () {
      return getJSON(API + '/about?fields=' + encodeURIComponent('user(emailAddress,displayName)'));
    }).then(function (r) {
      cfg.email = r.user && r.user.emailAddress;
      save();
      setStatus(configured() ? status.state : 'local');
      return cfg.email;
    });
  }

  function clearMarkers() {
    ['mainFileId', 'lastRemote', 'lastLocal', 'lastBackup', 'lastDaily', 'lastFile'].forEach(function (k) { delete cfg[k]; });
  }

  function disconnect() {
    clearTimeout(timer); timer = null;
    if (cfg.token && gisReady()) google.accounts.oauth2.revoke(cfg.token, function () {});
    ['token', 'tokenExp', 'email', 'folderId', 'folderName', 'folderPath'].forEach(function (k) { delete cfg[k]; });
    clearMarkers();
    tokenClient = null;
    save();
    setStatus('local');
  }

  function listFolders(parent) {
    var folders = "mimeType='" + FOLDER_MIME + "' and trashed=false and ";
    var own = listFiles(folders + quote(parent) + ' in parents', 'id,name', 'name');
    if (parent !== 'root') return own;
    /* A manager's account reaches the owner's folder through "Shared with me" or a shared drive. */
    function extra(p, note) {
      return p.then(function (list) {
        return list.map(function (f) { return { id: f.id, name: f.name, note: note }; });
      }, function () { return []; });
    }
    return Promise.all([own,
      extra(listFiles(folders + 'sharedWithMe = true', 'id,name'), 'shared with you'),
      extra(getJSON(API + '/drives?pageSize=100').then(function (r) { return r.drives || []; }), 'shared drive')
    ]).then(function (r) { return r[0].concat(r[1], r[2]); });
  }
  function createFolder(parent, name) {
    return getJSON(API + '/files?fields=id,name&supportsAllDrives=true', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, mimeType: FOLDER_MIME, parents: [parent] })
    });
  }
  function folderPath(id) {
    var names = [];
    function up(next, depth) {
      return getJSON(API + '/files/' + encodeURIComponent(next) + '?fields=id,name,parents&supportsAllDrives=true').then(function (f) {
        names.unshift(f.name);
        var p = f.parents && f.parents[0];
        return p && depth < 12 ? up(p, depth + 1) : names.join(' / ');
      }, function (e) {
        if (names.length) return names.join(' / ');
        throw e;
      });
    }
    return up(id, 0);
  }

  function setFolder(folder) {
    return folderPath(folder.id).then(function (path) {
      clearTimeout(timer); timer = null;
      cfg.folderId = folder.id; cfg.folderName = folder.name; cfg.folderPath = path;
      clearMarkers();
      save();
      return backupNow(false);
    });
  }

  /* Folders anywhere in Drive that already hold a Farm Pro backup. */
  function findFarmFolders() {
    return listFiles(tagged('main'), BACKUP_FIELDS, 'modifiedTime desc').then(function (files) {
      var seen = {}, out = [];
      files.forEach(function (f) {
        var p = f.parents && f.parents[0];
        if (!p || seen[p]) return;
        seen[p] = 1;
        out.push({ id: p, name: (f.appProperties && f.appProperties.name) || f.name, saved: f.modifiedTime });
      });
      return Promise.all(out.map(function (o) {
        return folderPath(o.id).then(function (path) { o.path = path; return o; }, function () { o.path = '(folder)'; return o; });
      }));
    });
  }

  function listRestorePoints() {
    return Promise.all([findBackups('main'), findBackups('daily')]).then(function (r) {
      return r[0].concat(r[1]).sort(function (a, b) { return b.modifiedTime.localeCompare(a.modifiedTime); });
    });
  }

  function restore(file) {
    return download(file.id).then(FP.parseBackup).then(function (data) {
      return store.replaceAll(data, 'restored the backup "' + file.name + '"');
    }).then(function () { return backupNow(false); });
  }

  FP.drive = {
    cfg: cfg, save: save,
    available: available, configured: configured, clientId: clientId, tokenValid: tokenValid,
    startup: startup, sync: sync, backupNow: backupNow, schedule: schedule,
    connect: connect, disconnect: disconnect, loadGis: loadGis,
    listFolders: listFolders, createFolder: createFolder, folderPath: folderPath, setFolder: setFolder,
    findFarmFolders: findFarmFolders, listRestorePoints: listRestorePoints, restore: restore,
    get status() { return status; }, statusText: statusText,
    onStatus: function (f) { statusFns.push(f); f(status); },
    onNotice: function (f) { noticeFns.push(f); },
    onSigninFailed: function (f) { signinFns.push(f); }
  };
})();
