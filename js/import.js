/*
 * Turns the yearly "grain expense / grain sales" workbooks into Farm Pro records, and adds up each
 * year the same way the workbook's REPORT page does so the two can be compared. No DOM, no storage.
 */
(function (root) {
  'use strict';
  var FP = root.FP = root.FP || {};

  var MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  var CROPS = [['barley', 'Barley'], ['canola', 'Canola'], ['lentil', 'Lentils'], ['lintil', 'Lentils'],
    ['oat', 'Oats'], ['pea', 'Peas'], ['wheat', 'Wheat']];
  /* First match wins. */
  var RULES = [
    [/\bgerm|\bvigou?r|clean/, 'Cleaning & testing'],
    [/bait|gopher/, 'Pest control'],
    [/teraxxa|terexxa|rancona|sombrero|apron|seed treat/, 'Seed treatment'],
    [/truck|freight|hauling/, 'Trucking'],
    [/\brent\b/, 'Land rent'],
    [/spraying|spreading|custom|agronomy/, 'Custom work'],
    [/\bfees?\b|levy|alberta canola/, 'Fees & levies'],
    [/urea|\b\d\d-\d+-\d|bio-?sul|crystal green|agtiv|granular|fertili|phosph|sulph/, 'Fertilizer'],
    [/chemical|\bedge\b|\bselect\b|smoke \d|glyphosate|\ba ?m ?s\b|herbicide|fungicide/, 'Chemical'],
    [/extractor|auger|\bbins?\b|hopper/, 'Equipment & storage'],
    [/bags?\b|fastener|twine/, 'Supplies'],
    [/crop inputs/, 'Crop inputs (mixed invoice)']
  ];

  function text(v) {
    if (v === undefined || v === null) return '';
    var s = String(v).replace(/\s+/g, ' ').trim();
    return s.charAt(0) === '#' ? '' : s;
  }
  function number(v) { return typeof v === 'number' && isFinite(v) ? v : null; }
  function cents(n) { return Math.round(n * 100) / 100; }
  function money(v) { var n = number(v); return n ? cents(n) : null; }

  function crops(words) {
    var found = [];
    words = words.join(' ').toLowerCase();
    CROPS.forEach(function (c) {
      if (new RegExp('\\b' + c[0]).test(words) && found.indexOf(c[1]) < 0) found.push(c[1]);
    });
    return found;
  }
  function category(item, tags, unit, qty, total) {
    var low = item.toLowerCase();
    for (var i = 0; i < RULES.length; i++) if (RULES[i][0].test(low)) return RULES[i][1];
    var tagged = tags.map(function (t) { return t.toLowerCase(); });
    if (tagged.indexOf('feed') >= 0) return 'Feed';
    if (tagged.indexOf('cleaning') >= 0) return 'Cleaning & testing';
    /* A grain variety at well under $2 a bushel is a cleaning charge, not a seed purchase. */
    if (/^bushel/i.test(unit) && qty && total && total / qty < 2) return 'Cleaning & testing';
    if (/\b(dk ?\d|p\d{3,4}|l\d{3}pc)|invigor/.test(low) || crops([item]).length) return 'Seed';
    return 'Other';
  }

  /* One workbook. */
  function readBook(book, fileName, fields) {
    function find(pattern) { return book.sheets.filter(function (s) { return pattern.test(s.name.trim()); })[0]; }
    var info = find(/^INFORMATION\.SHEET$/i);
    function at(sheet, row, col) { return sheet && sheet.rows[row] ? sheet.rows[row][col] : undefined; }
    var year = info ? Math.floor(Number(at(info, 8, 4))) : 0;
    if (!info || !(year >= 2000 && year <= 2100)) {
      throw new Error('“' + fileName + '” is not the farm’s yearly workbook: it needs an INFORMATION.SHEET page with the year in cell D8.');
    }
    var out = {
      year: year, file: fileName, farm: text(at(info, 7, 4)), acres: number(at(info, 9, 4)),
      records: [], warnings: []
    };

    /* The data rows of a page, down to the page's own totals. */
    function rows(pattern, label, first, width, each) {
      var sheet = find(pattern);
      if (!sheet) { out.warnings.push(year + ': there is no ' + label + ' page'); return; }
      for (var n = first; n < sheet.rows.length; n++) {
        var start = text(at(sheet, n, 1));
        if (start.indexOf('---') === 0 || start.toUpperCase() === 'TOTAL') return;
        var v = [];
        for (var c = 1; c <= width; c++) v.push(at(sheet, n, c));
        each(n, v);
      }
    }
    function date(month, day, where) {
      var m = MONTHS.indexOf(text(month).toLowerCase().slice(0, 3));
      var d = typeof day === 'number' ? Math.floor(day) : /^\s*\d+\s*$/.test(day || '') ? Number(day) : NaN;
      if (m >= 0 && d >= 1 && d <= new Date(Date.UTC(year, m + 1, 0)).getUTCDate()) {
        return year + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
      }
      out.warnings.push(where + ': the date was not understood (' + (text(month) || 'no month') + ' ' + (text(day) || 'no day') + ')');
      return '';
    }
    function checkMonth(iso, monthNo, where) {
      var m = number(monthNo);
      if (iso && m && Math.floor(m) !== Number(iso.slice(5, 7))) {
        out.warnings.push(where + ': dated ' + iso + ' but the month number column says ' + Math.floor(m) + ' (kept ' + iso + ')');
      }
    }
    /* A dollar amount, and how it is written in the record's permanent id. */
    function amountKey(raw) {
      var n = money(raw);
      if (n === null) return 'None';
      return Number.isInteger(n) && !Number.isInteger(raw) ? n + '.0' : String(n);
    }
    function add(record, key) { record.key = key; out.records.push(record); }
    function plain(v) { return v === null || v === undefined ? 'None' : String(v); }

    rows(/^EXPENSE$/i, 'EXPENSE', 7, 13, function (n, v) {
      var item = text(v[2]), party = text(v[3]);
      if (!item && !party) return;
      var where = year + ' expense row ' + n + ' (' + item + ', ' + party + ')';
      var iso = date(v[0], v[1], where);
      checkMonth(iso, v[9], where);
      var qty = number(v[4]), unit = text(v[5]);
      if (qty === null && text(v[4]) && number(v[5]) !== null) { qty = number(v[5]); unit = text(v[4]); } // typed the other way round
      else if (number(v[5]) !== null) unit = '';
      var total = money(v[6]);
      if (total === null) out.warnings.push(where + ': no dollar amount');
      var tags = [v[8], v[10], v[11], v[12]].map(text).filter(Boolean);
      var cropYears = tags.filter(function (t) { return /^20[2-4]\d$/.test(t); });
      var places = tags.filter(function (t) {
        return fields.some(function (f) { return t.toLowerCase().indexOf(f.toLowerCase()) >= 0; });
      });
      var cat = category(item, tags, unit, qty, total);
      var grown = cat === 'Pest control' ? [] : crops([item].concat(tags));
      var notes = [];
      tags.forEach(function (t) {
        if (places.indexOf(t) < 0 && !/^20[2-4]\d$/.test(t) && notes.indexOf(t) < 0 && !/^(crop|seed)$/i.test(t)) notes.push(t);
      });
      add({
        kind: 'expense', date: iso, item: item, party: party, qty: qty, unit: unit, total: total, category: cat,
        crop: grown.length === 1 ? grown[0] : '', cropYear: cropYears.length ? Number(cropYears[0]) : null,
        field: places[0] || '', notes: notes.join(', ')
      }, ['expense', '', iso, '', party, item, plain(qty), amountKey(v[6])]);
    });

    rows(/^GRAIN SALES/i, 'GRAIN SALES', 7, 15, function (n, v) {
      var party = text(v[2]);
      if (!party || (money(v[5]) === null && number(v[4]) === null)) return;
      var item = text(v[3]), note = text(v[14]);
      if (/^(bushels|bu)$/i.test(item)) { item = note; note = ''; }
      item = item.replace('Lintils', 'Lentils');
      var where = year + ' grain sales row ' + n + ' (' + party + ', ' + item + ')';
      var iso = date(v[0], v[1], where);
      checkMonth(iso, v[13], where);
      var qty = number(v[4]), unit = 'bu', type = 'grain', counted = false;
      if (/straw/i.test(item)) { unit = 'bales'; type = 'straw'; }
      var acres = /^([\d.]+)\s*acres?/i.exec(text(v[4]));
      if (acres || /^custom/i.test(note)) {
        if (acres) { qty = Number(acres[1]); counted = true; }
        unit = 'acres'; type = 'custom';
      }
      var total = money(v[5]);
      if (total === null) out.warnings.push(where + ': no dollar amount');
      var notes = [note, text(v[11])].filter(Boolean);
      if (text(v[12]) && number(v[12]) === null) notes.push(text(v[12]));
      function percent(x) { return x !== null && x < 1 ? cents(x * 100) : x; }
      add({
        kind: 'income', type: type, date: iso, party: party, item: item, qty: qty, unit: unit, total: total,
        price: type === 'grain' ? number(v[10]) : null, weight: type === 'grain' ? number(v[7]) : null,
        protein: percent(number(v[9])), dockage: percent(number(v[12])), notes: notes.join(', ')
      }, ['income', type, iso, '', party, item,
        counted && Number.isInteger(qty) ? qty + '.0' : plain(qty), amountKey(v[5])]);
    });

    rows(/^SEED (REBATE|REBAITS)/i, 'SEED REBATE', 8, 6, function (n, v) {
      var party = text(v[2]);
      if (!party || money(v[5]) === null) return;
      var iso = date(v[0], v[1], year + ' seed rebates row ' + n + ' (' + party + ')');
      add({ kind: 'income', type: 'rebate', date: iso, party: party, item: 'Seed rebate', qty: null, unit: '', total: money(v[5]), notes: '' },
        ['income', 'rebate', iso, '', party, 'Seed rebate', 'None', amountKey(v[5])]);
    });

    rows(/^SCREENING/i, 'SCREENING SALES', 7, 11, function (n, v) {
      var party = text(v[2]);
      if (!party || money(v[5]) === null) return;
      var where = year + ' screenings row ' + n + ' (' + party + ')';
      var iso = date(v[0], v[1], where);
      checkMonth(iso, v[9], where);
      add({
        kind: 'income', type: 'screening', date: iso, party: party, item: text(v[10]), qty: number(v[4]), unit: 'bu',
        total: money(v[5]), weight: number(v[7]), notes: ''
      }, ['income', 'screening', iso, '', party, text(v[10]), plain(number(v[4])), amountKey(v[5])]);
    });

    rows(/^PRO\. ?SHEET/i, 'PRO. SHEET', 3, 4, function (n, v) {
      var variety = text(v[1]), total = number(v[2]), used = number(v[3]);
      if (!variety || (!total && !used)) return;
      var item = variety.toLowerCase().replace(/(^|[^a-z])([a-z])/g, function (all, before, ch) { return before + ch.toUpperCase(); });
      add({ kind: 'bin', year: year, item: item, total: total, used: used, unit: 'bu', notes: '' },
        ['bin', '', '', year, '', item, '', plain(total)]);
    });

    var report = find(/^REPORT$/i);
    out.sheetIncome = number(at(report, 10, 7));
    out.sheetCosts = number(at(report, 8, 7));
    return out;
  }

  function sha1(s) {
    var subtle = (root.crypto || require('crypto').webcrypto).subtle;
    return subtle.digest('SHA-1', new TextEncoder().encode(s)).then(function (buf) {
      return Array.prototype.map.call(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    });
  }

  /*
   * books: [{ name, sheets }] as given by FP.readWorkbook plus the file name.
   * fields: farm location names; a note that mentions one is filed under Field.
   * Gives { data, years: [{ year, costs, sales, income, expense, sheetIncome, sheetCosts }], warnings }.
   * The same row always gets the same id, so loading a workbook twice adds nothing.
   */
  FP.importWorkbooks = function (books, fields) {
    return Promise.resolve().then(function () {
      var read = books.map(function (b) { return readBook(b, b.name, fields || []); })
        .sort(function (a, b) { return a.year - b.year; });
      read.forEach(function (b, i) {
        if (i && read[i - 1].year === b.year) {
          throw new Error('“' + read[i - 1].file + '” and “' + b.file + '” are both for ' + b.year + '. Pick one of them.');
        }
      });

      var now = FP.nowISO(), seen = {}, records = [], settings = {}, warnings = [];
      read.forEach(function (b) {
        b.records.forEach(function (r) {
          var key = r.key.join('|');
          seen[key] = (seen[key] || 0) + 1;
          r.hash = key + '|' + seen[key];
          records.push(r);
        });
        settings['acres:' + b.year] = { v: b.acres, u: now };
        settings.farmName = { v: b.farm, u: now };
        warnings = warnings.concat(b.warnings);
      });
      var years = read.map(function (b) {
        function of(kind) { return b.records.filter(function (r) { return r.kind === kind; }); }
        function sum(list) { return cents(list.reduce(function (t, r) { return t + (r.total || 0); }, 0)); }
        return {
          year: b.year, costs: of('expense').length, sales: of('income').length,
          income: sum(of('income')), expense: sum(of('expense')), sheetIncome: b.sheetIncome, sheetCosts: b.sheetCosts
        };
      });

      return Promise.all(records.map(function (r) { return sha1(r.hash); })).then(function (hashes) {
        records.forEach(function (r, i) {
          r.id = 'imp-' + hashes[i].slice(0, 18);
          r.src = 'import'; r.updated = now; r.by = '';
          delete r.key; delete r.hash;
        });
        var data = FP.cleanData({
          savedAt: now, settings: settings, records: records,
          log: [{ t: now, text: 'imported ' + records.length + ' records from spreadsheets' }]
        });
        return { data: data, years: years, warnings: warnings };
      });
    });
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = FP;
})(typeof window !== 'undefined' ? window : globalThis);
