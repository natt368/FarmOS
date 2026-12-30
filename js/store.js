/* Where the records live on this computer: IndexedDB, or localStorage if that is not available. */
(function () {
  'use strict';
  var FP = window.FP;
  var DB = 'farmpro', KV = 'kv', KEY = 'state', LS_KEY = 'farmpro.data';

  var db = null;
  var data = FP.emptyData();
  var changeFns = [], localFns = [], errorFns = [];
  var channel = 'BroadcastChannel' in window ? new BroadcastChannel('farmpro') : null;
  var queue = Promise.resolve();

  function openDb() {
    return new Promise(function (resolve) {
      if (!window.indexedDB) return resolve(null);
      var req;
      try { req = indexedDB.open(DB, 1); } catch (e) { return resolve(null); }
      req.onupgradeneeded = function () { req.result.createObjectStore(KV); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
    });
  }

  function read() {
    if (!db) {
      try {
        var t = localStorage.getItem(LS_KEY);
        return Promise.resolve(t ? JSON.parse(t) : null);
      } catch (e) { return Promise.resolve(null); }
    }
    return new Promise(function (resolve, reject) {
      var req = db.transaction(KV, 'readonly').objectStore(KV).get(KEY);
      req.onsuccess = function () { resolve(req.result || null); };
      req.onerror = function () { reject(req.error); };
    });
  }

  /* Read, change and write in one step, so two open tabs cannot undo each other. */
  function commit(change) {
    var run = function () {
      if (!db) {
        return read().then(function (cur) {
          var d = cur || FP.emptyData();
          var result = change(d);
          localStorage.setItem(LS_KEY, JSON.stringify(d));
          data = d;
          return result;
        });
      }
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(KV, 'readwrite');
        var store = tx.objectStore(KV);
        var d, result, failed;
        var req = store.get(KEY);
        req.onsuccess = function () {
          try {
            d = req.result || FP.emptyData();
            result = change(d);
            store.put(d, KEY);
          } catch (e) { failed = e; tx.abort(); }
        };
        tx.oncomplete = function () { data = d; resolve(result); };
        tx.onerror = tx.onabort = function () { reject(failed || tx.error || new Error('Could not save')); };
      });
    };
    var p = queue.then(run);
    queue = p.catch(function () {});
    return p.then(function (result) {
      if (channel) channel.postMessage('changed');
      return result;
    }, function (e) {
      errorFns.forEach(function (f) { f(e); });
      throw e;
    });
  }

  function emit() { changeFns.forEach(function (f) { f(); }); }
  function emitLocal() { localFns.forEach(function (f) { f(); }); }

  /* One change made by the person at this computer. */
  function userChange(change) {
    return commit(function (d) {
      var r = change(d);
      d.savedAt = FP.laterThan(d.savedAt);
      return r;
    }).then(function (r) { emit(); emitLocal(); return r; });
  }

  function note(d, text) {
    d.log.push({ t: FP.nowISO(), text: (store.who ? store.who + ' ' : '') + text });
    d.log = FP.joinLogs(d.log, []);
  }
  function describe(r) {
    var what = [r.item, r.party].filter(Boolean).join(', ') || r.kind;
    var money = r.total ? ' $' + r.total.toLocaleString('en-CA') : '';
    return (r.kind === 'expense' ? 'expense: ' : r.kind === 'income' ? 'income: ' : 'yield: ') + what + money;
  }

  var store = {
    who: '',
    get data() { return data; },
    get savedAt() { return data.savedAt; },

    init: function () {
      return openDb().then(function (opened) {
        db = opened;
        return read();
      }).then(function (cur) {
        data = cur || FP.emptyData();
        if (channel) channel.onmessage = function () {
          read().then(function (d) { if (d) { data = d; emit(); } });
        };
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
      });
    },

    onChange: function (fn) { changeFns.push(fn); },
    onLocalChange: function (fn) { localFns.push(fn); },
    onError: function (fn) { errorFns.push(fn); },
    hasRecords: function () { return FP.hasRecords(data); },

    saveRecord: function (rec) {
      return userChange(function (d) {
        var prev = rec.id && d.records[rec.id];
        var r = FP.cleanRecord(Object.assign({}, prev || {}, rec, { id: rec.id || FP.newId() }));
        r.updated = FP.laterThan(prev && prev.updated);
        r.src = 'manual';
        if (!prev) r.by = store.who;
        d.records[r.id] = r;
        note(d, (prev ? 'changed ' : 'added ') + describe(r));
        return r;
      });
    },

    deleteRecord: function (id) {
      return userChange(function (d) {
        var r = d.records[id];
        if (!r) return;
        d.tombs[id] = FP.laterThan(r.updated);
        delete d.records[id];
        note(d, 'deleted ' + describe(r));
      });
    },

    setSetting: function (key, value) {
      return userChange(function (d) {
        var prev = d.settings[key];
        d.settings[key] = { v: value, u: FP.laterThan(prev && prev.u) };
      });
    },

    addFromFile: function (incoming) {
      return userChange(function (d) {
        var res = FP.addRecords(d, incoming);
        note(d, 'added ' + res.added + ' records from a file');
        return res;
      });
    },

    /* A deliberate replace (restore or erase): other computers take this version. */
    replaceAll: function (incoming, what) {
      return userChange(function (d) {
        var now = FP.laterThan(FP.merge(d, incoming).data.savedAt);
        d.records = FP.clone(incoming.records);
        d.tombs = FP.clone(incoming.tombs);
        d.settings = FP.clone(incoming.settings);
        d.log = FP.joinLogs(d.log, incoming.log);
        d.replacedAt = now;
        d.savedAt = now;
        note(d, what || 'replaced all records');
      });
    },

    /* Combine a copy from Google Drive into this computer. Does not count as a change made here. */
    mergeRemote: function (remote) {
      return commit(function (d) {
        var res = FP.merge(d, remote);
        Object.keys(res.data).forEach(function (k) { d[k] = res.data[k]; });
        return {
          mode: res.mode, fromRemote: res.fromRemote,
          needsUpload: !FP.sameData(res.data, remote), savedAt: d.savedAt
        };
      }).then(function (r) { emit(); return r; });
    },

    exportJSON: function () { return FP.toBackup(data); },

    gzipBackup: function () { return FP.gzip(JSON.stringify(FP.toBackup(data))); }
  };

  /* Backups are gzip JSON; plain JSON is read too. */
  FP.gzip = function (text) {
    var bytes = new TextEncoder().encode(text);
    if (!window.CompressionStream) return Promise.resolve(bytes);
    var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  };
  FP.parseBackup = function (buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    var text;
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (!window.DecompressionStream) {
        return Promise.reject(new Error('This browser is too old to open a compressed backup. Update it and try again.'));
      }
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      text = new Response(stream).text();
    } else {
      text = Promise.resolve(new TextDecoder().decode(bytes));
    }
    return text.then(function (t) {
      var obj;
      try { obj = JSON.parse(t); } catch (e) { throw new Error('This file is not a Farm Pro backup.'); }
      return FP.fromBackup(obj);
    }, function () { throw new Error('This backup file is damaged and cannot be opened.'); });
  };

  FP.store = store;
})();
