/* Farm Pro core: pure data rules (no DOM, no storage), so it can be tested in Node. */
(function (root) {
  'use strict';
  var FP = root.FP = root.FP || {};

  var APP = 'farmpro';
  var LOG_KEEP_MS = 2 * 365 * 24 * 3600 * 1000;

  var CATEGORIES = ['Seed', 'Seed treatment', 'Fertilizer', 'Chemical', 'Crop inputs (mixed invoice)',
    'Custom work', 'Cleaning & testing', 'Trucking', 'Land rent', 'Equipment & storage', 'Supplies',
    'Fees & levies', 'Feed', 'Pest control', 'Other'];

  var INCOME_TYPES = { grain: 'Grain sale', rebate: 'Seed rebate', screening: 'Screenings',
    straw: 'Straw', custom: 'Custom work', other: 'Other income' };

  /* The five fixed slices of the per-acre bar. Colour follows the slice, never its rank. */
  var COST_GROUPS = [
    { key: 'seed', label: 'Seed and treatment', cats: ['Seed', 'Seed treatment'] },
    { key: 'fert', label: 'Fertilizer', cats: ['Fertilizer'] },
    { key: 'chem', label: 'Chemical', cats: ['Chemical'] },
    { key: 'mixed', label: 'Mixed crop invoices', cats: ['Crop inputs (mixed invoice)'] },
    { key: 'other', label: 'Everything else', cats: null }
  ];

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
    return isFinite(n) ? n : null;
  }
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function round2(n) { return Math.round(n * 100) / 100; }

  function nowISO() { return new Date().toISOString(); }
  /* A stamp that is always later than the one before it, even if the clock is not. */
  function laterThan(prev) {
    var t = Date.now();
    if (prev) { var p = Date.parse(prev); if (isFinite(p) && t <= p) t = p + 1; }
    return new Date(t).toISOString();
  }
  function newId() {
    var a = new Uint8Array(9);
    (root.crypto || require('crypto').webcrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  function emptyData() {
    return { savedAt: '', replacedAt: '', records: {}, tombs: {}, settings: {}, log: [] };
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function later(a, b) { return (a || '') >= (b || '') ? (a || '') : (b || ''); }

  /* ---- records coming from a file or Drive are cleaned before use ---- */
  function cleanRecord(r) {
    if (!r || typeof r !== 'object' || !r.id) return null;
    var kind = r.kind;
    if (kind !== 'expense' && kind !== 'income' && kind !== 'bin') return null;
    var o = { id: str(r.id), kind: kind, updated: str(r.updated), src: str(r.src), by: str(r.by) };
    if (kind === 'bin') {
      o.year = num(r.year); o.item = str(r.item); o.total = num(r.total); o.used = num(r.used);
      o.unit = str(r.unit); o.notes = str(r.notes);
      return o;
    }
    o.date = /^\d{4}-\d\d-\d\d$/.test(str(r.date)) ? r.date : '';
    o.item = str(r.item); o.party = str(r.party); o.qty = num(r.qty); o.unit = str(r.unit);
    o.total = num(r.total); o.notes = str(r.notes);
    if (kind === 'expense') {
      o.category = str(r.category) || 'Other'; o.crop = str(r.crop);
      o.cropYear = num(r.cropYear); o.field = str(r.field);
    } else {
      o.type = INCOME_TYPES[r.type] ? r.type : 'other';
      o.price = num(r.price); o.weight = num(r.weight); o.protein = num(r.protein);
      o.dockage = num(r.dockage);
    }
    return o;
  }

  function cleanData(d) {
    var out = emptyData();
    out.savedAt = str(d.savedAt); out.replacedAt = str(d.replacedAt);
    var recs = Array.isArray(d.records) ? d.records : Object.keys(d.records || {}).map(function (k) { return d.records[k]; });
    recs.forEach(function (r) { var c = cleanRecord(r); if (c) out.records[c.id] = c; });
    Object.keys(d.tombs || {}).forEach(function (k) { out.tombs[k] = str(d.tombs[k]); });
    Object.keys(d.settings || {}).forEach(function (k) {
      var s = d.settings[k];
      if (s && typeof s === 'object' && 'v' in s) out.settings[k] = { v: s.v, u: str(s.u) };
    });
    (d.log || []).forEach(function (e) { if (e && e.t) out.log.push({ t: str(e.t), text: str(e.text) }); });
    return out;
  }

  /* One document holds everything. */
  function toBackup(data) {
    return {
      app: APP, version: 1, exported: nowISO(), savedAt: data.savedAt, replacedAt: data.replacedAt,
      settings: data.settings,
      records: Object.keys(data.records).sort().map(function (k) { return data.records[k]; }),
      tombs: data.tombs, log: data.log
    };
  }
  function fromBackup(obj) {
    if (!obj || obj.app !== APP || !Array.isArray(obj.records)) {
      throw new Error('This file is not a Farm Pro backup.');
    }
    if (obj.version > 1) throw new Error('This backup was made by a newer Farm Pro. Reload the app, then try again.');
    return cleanData(obj);
  }

  function joinLogs(a, b, now) {
    var seen = {}, out = [], cut = (now || Date.now()) - LOG_KEEP_MS;
    (a || []).concat(b || []).forEach(function (e) {
      var k = e.t + '\u0000' + e.text;
      if (seen[k] || Date.parse(e.t) < cut) return;
      seen[k] = 1; out.push(e);
    });
    out.sort(function (x, y) { return x.t < y.t ? -1 : x.t > y.t ? 1 : 0; });
    return out;
  }

  /*
   * Combine this computer's data (local) with another copy (remote).
   * A deliberate replace (restore, erase) wins: only things typed after it survive from the other side.
   * Otherwise the newer version of each record wins and deletions stay deleted.
   */
  function merge(local, remote) {
    var lr = local.replacedAt || '', rr = remote.replacedAt || '';
    var base = local, other = remote, since = '', mode = 'merged';
    if (rr > lr) { base = remote; other = local; since = rr; mode = 'remote'; }
    else if (lr > rr) { since = lr; mode = 'local'; }

    var out = emptyData();
    out.records = clone(base.records);
    out.tombs = clone(base.tombs);
    out.settings = clone(base.settings);

    Object.keys(other.tombs).forEach(function (id) {
      var t = other.tombs[id];
      if (since && t <= since) return;
      out.tombs[id] = later(out.tombs[id], t);
    });
    Object.keys(other.records).forEach(function (id) {
      var r = other.records[id];
      if (since && !(r.updated > since)) return;
      var mine = out.records[id];
      if (!mine || r.updated > mine.updated) out.records[id] = clone(r);
    });
    Object.keys(out.records).forEach(function (id) {
      if (out.tombs[id] && out.tombs[id] >= out.records[id].updated) delete out.records[id];
    });
    Object.keys(other.settings).forEach(function (k) {
      var s = other.settings[k];
      if (since && !(s.u > since)) return;
      if (!out.settings[k] || s.u > out.settings[k].u) out.settings[k] = clone(s);
    });
    out.log = joinLogs(local.log, remote.log);
    out.savedAt = later(local.savedAt, remote.savedAt);
    out.replacedAt = later(lr, rr);

    var fromRemote = 0;
    Object.keys(out.records).forEach(function (id) {
      var was = local.records[id];
      if (!was || was.updated !== out.records[id].updated) fromRemote++;
    });
    Object.keys(local.records).forEach(function (id) { if (!out.records[id]) fromRemote++; });
    return { data: out, mode: mode, fromRemote: fromRemote };
  }

  /* True when two copies hold the same records, deletions and settings (the log is ignored). */
  function sameData(a, b) {
    function sig(d) {
      return JSON.stringify([
        d.replacedAt || '',
        Object.keys(d.records).sort().map(function (k) { return k + '@' + d.records[k].updated; }),
        Object.keys(d.tombs).sort().map(function (k) { return k + '@' + d.tombs[k]; }),
        Object.keys(d.settings).sort().map(function (k) { return k + '@' + d.settings[k].u; })
      ]);
    }
    return sig(a) === sig(b);
  }

  function hasRecords(d) {
    return Object.keys(d.records).length > 0 || Object.keys(d.tombs).length > 0;
  }

  /*
   * Add the records of a spreadsheet or backup file without removing anything typed here.
   * A record is only overwritten if it was itself imported and never edited since.
   * Deleted records stay deleted.
   */
  function addRecords(data, incoming) {
    var res = { added: 0, updated: 0, kept: 0 };
    var stamp = laterThan(data.savedAt);
    function content(r) { var c = clone(r); delete c.updated; return JSON.stringify(c); }
    Object.keys(incoming.records).forEach(function (id) {
      var inc = incoming.records[id], cur = data.records[id];
      if (data.tombs[id]) { res.kept++; return; }
      if (!cur) { data.records[id] = clone(inc); data.records[id].updated = stamp; res.added++; return; }
      if (cur.src === 'import' && content(cur) !== content(inc)) {
        data.records[id] = clone(inc); data.records[id].updated = stamp; res.updated++; return;
      }
      res.kept++;
    });
    Object.keys(incoming.settings).forEach(function (k) {
      if (!data.settings[k] || data.settings[k].v === '' || data.settings[k].v === null) {
        data.settings[k] = { v: incoming.settings[k].v, u: stamp };
      }
    });
    data.log = joinLogs(data.log, incoming.log);
    return res;
  }

  /* ---- reports ---- */
  function setting(data, key, fallback) {
    var s = data.settings[key];
    return s && s.v !== null && s.v !== '' ? s.v : fallback;
  }
  function list(data, kind) {
    return Object.keys(data.records).map(function (k) { return data.records[k]; })
      .filter(function (r) { return r.kind === kind; });
  }
  /* basis 'paid': the year the money moved. basis 'crop': the crop year a cost is for. */
  function yearOf(r, basis) {
    if (r.kind === 'bin') return r.year;
    if (basis === 'crop' && r.kind === 'expense' && r.cropYear) return r.cropYear;
    return r.date ? Number(r.date.slice(0, 4)) : null;
  }
  function years(data) {
    var set = {};
    Object.keys(data.records).forEach(function (k) {
      var r = data.records[k];
      [yearOf(r, 'paid'), yearOf(r, 'crop')].forEach(function (y) { if (y) set[y] = 1; });
    });
    return Object.keys(set).map(Number).sort(function (a, b) { return b - a; });
  }
  function isBushels(r) { return r.type === 'grain' && /^(bu|bushels?)$/i.test(r.unit); }

  function groupOf(category) {
    for (var i = 0; i < COST_GROUPS.length - 1; i++) {
      if (COST_GROUPS[i].cats.indexOf(category) >= 0) return COST_GROUPS[i].key;
    }
    return 'other';
  }

  function summary(data, year, basis) {
    var s = { year: year, income: 0, expense: 0, bushels: 0, grainMoney: 0,
      months: [], byCategory: {}, byGroup: {}, byCommodity: {}, byType: {}, needsLook: [] };
    for (var m = 0; m < 12; m++) s.months.push({ income: 0, expense: 0 });
    COST_GROUPS.forEach(function (g) { s.byGroup[g.key] = 0; });
    Object.keys(data.records).forEach(function (k) {
      var r = data.records[k];
      if (r.kind === 'bin' || yearOf(r, basis) !== year) return;
      var money = r.total || 0;
      if (!r.total) s.needsLook.push({ id: r.id, why: 'No dollar amount' });
      /* A cost bought the fall before counts toward its crop year, ahead of January. */
      var month = r.date ? Number(r.date.slice(5, 7)) - 1 : null;
      var sameYear = r.date && Number(r.date.slice(0, 4)) === year;
      if (month !== null) {
        var slot = sameYear ? month : (Number(r.date.slice(0, 4)) < year ? 0 : 11);
        s.months[slot][r.kind] += money;
      }
      if (r.kind === 'expense') {
        s.expense += money;
        s.byCategory[r.category] = (s.byCategory[r.category] || 0) + money;
        s.byGroup[groupOf(r.category)] += money;
      } else {
        s.income += money;
        s.byType[r.type] = (s.byType[r.type] || 0) + money;
        if (isBushels(r)) {
          var c = r.item || 'Unnamed';
          var row = s.byCommodity[c] = s.byCommodity[c] || { item: c, bushels: 0, money: 0 };
          row.bushels += r.qty || 0; row.money += money;
          s.bushels += r.qty || 0; s.grainMoney += money;
        }
      }
    });
    s.income = round2(s.income); s.expense = round2(s.expense);
    s.balance = round2(s.income - s.expense);
    s.acres = num(setting(data, 'acres:' + year, null));
    s.avgPrice = s.bushels ? s.grainMoney / s.bushels : null;
    s.commodities = Object.keys(s.byCommodity).map(function (k) {
      var c = s.byCommodity[k]; c.avg = c.bushels ? c.money / c.bushels : null; return c;
    }).sort(function (a, b) { return b.money - a.money; });
    s.categories = Object.keys(s.byCategory).map(function (k) { return { item: k, money: s.byCategory[k] }; })
      .sort(function (a, b) { return b.money - a.money; });
    return s;
  }

  Object.assign(FP, {
    APP: APP, CATEGORIES: CATEGORIES, INCOME_TYPES: INCOME_TYPES, COST_GROUPS: COST_GROUPS,
    num: num, round2: round2, nowISO: nowISO, laterThan: laterThan, newId: newId,
    emptyData: emptyData, clone: clone, cleanRecord: cleanRecord, cleanData: cleanData,
    toBackup: toBackup, fromBackup: fromBackup, joinLogs: joinLogs, merge: merge, sameData: sameData,
    hasRecords: hasRecords, addRecords: addRecords, setting: setting, list: list, yearOf: yearOf,
    years: years, summary: summary, groupOf: groupOf, isBushels: isBushels
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = FP;
})(typeof window !== 'undefined' ? window : globalThis);
