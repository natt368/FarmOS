/* The screens: overview, income, expenses, yields, settings. */
(function () {
  'use strict';
  var FP = window.FP, ui = FP.ui, h = ui.h, add = ui.add, fmt = ui.fmt, store = FP.store;

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var state = {
    year: Number(localStorage.getItem('farmpro.year')) || null,
    costs: { q: '', category: '', party: '', crop: '', group: 'list' },
    sales: { q: '', type: '', party: '', item: '', group: 'list' },
    view: { expense: 'year', income: 'year' },
    history: { expense: { type: '', product: '', from: '', to: '' }, income: { type: '', product: '', from: '', to: '' } }
  };

  /* Which year an expense counts in. One choice for the whole farm, made in Settings. */
  function basis() { return FP.setting(store.data, 'basis', 'paid') === 'crop' ? 'crop' : 'paid'; }

  function yearList() {
    var list = FP.years(store.data), now = new Date().getFullYear();
    if (!list.length) list = [now];
    return list;
  }
  function year() {
    var list = yearList();
    if (list.indexOf(state.year) < 0) {
      /* Start on the newest year that is not in the future. */
      var now = new Date().getFullYear();
      state.year = list.filter(function (y) { return y <= now; })[0] || list[0];
    }
    return state.year;
  }
  function setYear(y) { state.year = y; localStorage.setItem('farmpro.year', y); FP.render(); }

  function byDate(a, b) { return b.date.localeCompare(a.date) || b.updated.localeCompare(a.updated); }
  function sum(list) { return list.reduce(function (t, r) { return t + (r.total || 0); }, 0); }
  function entries(kind, y) {
    var counted = kind === 'expense' ? basis() : 'paid';
    return FP.list(store.data, kind).filter(function (r) { return FP.yearOf(r, counted) === y; }).sort(byDate);
  }

  /* ---- files: the Excel workbooks, and Farm Pro's own backup file ---- */
  var EXCEL = '.xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  function failed(e) { ui.toast(e.message || 'The file could not be loaded.', true); }
  function chooseFiles(accept, multiple, then) {
    var input = h('input', { type: 'file', accept: accept, multiple: multiple });
    input.addEventListener('change', function () {
      if (input.files.length) then(Array.prototype.slice.call(input.files));
    });
    input.click();
  }

  function pickBackup() {
    chooseFiles('.json,.gz,application/json,application/gzip', false, function (files) {
      var file = files[0];
      file.arrayBuffer().then(function (buffer) {
        if (FP.looksLikeExcel(new Uint8Array(buffer))) return readSpreadsheets(files);
        return FP.parseBackup(buffer).then(function (data) { offerFile(file.name, data); });
      }).catch(failed);
    });
  }

  function pickSpreadsheets() { chooseFiles(EXCEL, true, readSpreadsheets); }
  function readSpreadsheets(files) {
    return Promise.all(files.map(function (file) {
      return file.arrayBuffer()
        .then(function (buffer) { return FP.readWorkbook(new Uint8Array(buffer)); })
        .then(function (book) { return { name: file.name, sheets: book.sheets }; },
          function (e) { throw new Error('“' + file.name + '”: ' + e.message); });
    })).then(function (books) {
      /* Check they are the right kind of workbook before opening the window. */
      return FP.importWorkbooks(books).then(function () { spreadsheetDialog(books); });
    }).catch(failed);
  }

  /* What the workbooks hold, checked against their own REPORT pages, before anything is added. */
  function spreadsheetDialog(books) {
    ui.dialog('Upload spreadsheet', function (body, close) {
      var preview = h('div', {});
      /* Locations already in the books are offered again, so a second upload files rows the same way. */
      var places = h('input', { type: 'text', id: 'import-fields', autocomplete: 'off',
        value: distinct(FP.list(store.data, 'expense'), 'field').map(function (o) { return o[0]; }).join(', '), onchange: show });
      var addButton = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: function () {
        read().then(function (res) {
          close();
          return store.addFromFile(res.data).then(function (done) {
            var now = new Date().getFullYear(), years = res.years.map(function (y) { return y.year; });
            var newest = years.filter(function (y) { return y <= now; }).pop() || years[0];
            ui.toast('Added ' + done.added + ' records' + (done.updated ? ', updated ' + done.updated : '') + '.', true);
            location.hash = '#overview';
            setYear(newest);
          });
        }).catch(failed);
      } }, 'Add to Farm Pro');

      function read() {
        return FP.importWorkbooks(books, places.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean));
      }
      function checked(mine, theirs) {
        if (theirs === null) return 'No total to compare';
        return Math.abs(mine - theirs) < 0.05 ? 'Matches' : 'Spreadsheet says ' + fmt.money(theirs);
      }
      function show() {
        read().then(function (res) {
          var would = FP.addRecords(FP.clone(store.data), res.data);
          var bins = Object.keys(res.data.records).filter(function (k) { return res.data.records[k].kind === 'bin'; }).length;
          var parts = [would.added + ' new'];
          if (would.updated) parts.push(would.updated + ' changed');
          if (would.kept) parts.push(would.kept + ' already in Farm Pro');
          function line(year, label, count, total, theirs) {
            return h('tr', {}, h('th', { scope: 'row' }, year + ' ' + label), h('td', { class: 'num' }, count),
              h('td', { class: 'num' }, fmt.money(total)), h('td', {}, checked(total, theirs)));
          }
          preview.textContent = '';
          add(preview, [
            h('table', { class: 'key' },
              h('thead', {}, h('tr', {}, h('th', {}, 'Found'), h('th', { class: 'num' }, 'Entries'),
                h('th', { class: 'num' }, 'Total'), h('th', {}, 'REPORT page'))),
              h('tbody', {}, res.years.map(function (y) {
                return [line(y.year, 'income', y.sales, y.income, y.sheetIncome),
                  line(y.year, 'expenses', y.costs, y.expense, y.sheetCosts)];
              }))),
            h('p', {}, h('strong', {}, parts.join(', ')), bins ? ' (including ' + bins + ' yield records).' : '.'),
            would.added && would.kept
              ? h('p', { class: 'muted' }, 'A row whose amount or quantity you changed since the last upload comes in as a second entry. Delete the old one.')
              : null,
            res.warnings.length ? h('details', {},
              h('summary', {}, res.warnings.length + ' rows worth checking'),
              h('ul', {}, res.warnings.map(function (w) { return h('li', {}, w); }))) : null
          ]);
          addButton.disabled = !(would.added || would.updated);
        }).catch(failed);
      }

      add(body, [
        preview,
        h('label', { class: 'field' }, h('span', {}, 'Farm locations written in your sheets (optional, separate with commas)'), places),
        h('p', { class: 'muted' }, 'Categories are guessed from product names, so look them over afterwards. Nothing already here is removed.'),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'), addButton)
      ]);
      show();
    });
  }

  function offerFile(name, data) {
    var all = Object.keys(data.records).map(function (k) { return data.records[k]; });
    var costs = all.filter(function (r) { return r.kind === 'expense'; }).length;
    var sales = all.filter(function (r) { return r.kind === 'income'; }).length;
    var empty = !store.hasRecords();
    function addThem() {
      return store.addFromFile(data).then(function (res) {
        ui.toast('Added ' + res.added + ' records' + (res.updated ? ', updated ' + res.updated : '') +
          (res.kept ? ', left ' + res.kept + ' as they were' : '') + '.', true);
      });
    }
    if (empty) return addThem().then(function () { location.hash = '#overview'; }, failed);
    ui.dialog('Load ' + name, function (body, close) {
      add(body, [
        h('p', {}, 'This file holds ' + sales + ' income and ' + costs + ' expense entries.'),
        h('p', {}, h('strong', {}, 'Add'), ' keeps everything already here and adds what is missing.'),
        h('p', {}, h('strong', {}, 'Replace'), ' removes what is here, on every computer, and puts the file in its place.'),
        h('div', { class: 'actions' },
          h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
          h('button', { type: 'button', class: 'btn danger-quiet', onclick: function () {
            ui.confirm('Replace all records?', 'Replace all records with the file ' + name + '?', 'Replace records', true).then(function (ok) {
              if (ok) { close(); store.replaceAll(data, 'restored the file "' + name + '"').then(function () { ui.toast('Records replaced.'); }, failed); }
            });
          } }, 'Replace'),
          h('button', { type: 'button', class: 'btn primary', onclick: function () { close(); addThem().catch(failed); } }, 'Add'))
      ]);
    });
  }

  /* A plain JSON copy of everything, saved to this computer. Drive backups are compressed. */
  function downloadBackup() {
    ui.saveFile('farm-pro-backup-' + fmt.today() + '.json', JSON.stringify(store.exportJSON(), null, 1), 'application/json');
    localStorage.setItem('farmpro.lastDownload', FP.nowISO());
  }

  function csv(name, head, rows) {
    function cell(v) {
      if (typeof v === 'number') return String(v);
      var s = v === null || v === undefined ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep a spreadsheet from running it as a formula
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    ui.saveFile(name, '\ufeff' + [head].concat(rows).map(function (r) { return r.map(cell).join(','); }).join('\r\n'), 'text/csv');
  }
  function exportCosts(list) {
    csv('farm-pro-expenses-' + year() + '.csv', ['Date', 'Product', 'Supplier', 'Quantity', 'Unit', 'Total', 'Category', 'Crop', 'Crop year', 'Field', 'Notes', 'Entered by'],
      list.map(function (r) { return [r.date, r.item, r.party, r.qty, r.unit, r.total, r.category, r.crop, r.cropYear, r.field, r.notes, r.by]; }));
  }
  function exportSales(list) {
    csv('farm-pro-income-' + year() + '.csv', ['Date', 'Kind', 'Buyer', 'Item', 'Quantity', 'Unit', 'Cheque total', 'Contract price', 'Bushel weight', 'Protein', 'Dockage', 'Notes', 'Entered by'],
      list.map(function (r) { return [r.date, FP.INCOME_TYPES[r.type], r.party, r.item, r.qty, r.unit, r.total, r.price, r.weight, r.protein, r.dockage, r.notes, r.by]; }));
  }

  /* ---- shared pieces ---- */
  function head(title) {
    var actions = Array.prototype.slice.call(arguments, 1);
    return h('div', { class: 'view-head' }, h('h1', {}, title), h('div', { class: 'head-actions' }, actions));
  }
  function button(label, cls, onclick) { return h('button', { type: 'button', class: 'btn ' + cls, onclick: onclick }, label); }

  /* ---- press and hold, for what cannot be taken back ---- */
  var HOLD_SECONDS = 60;
  var held = null; // while a button is being held: { missed: did the screen need redrawing? }

  /* The screen is not redrawn under a finger: that would start the minute over. */
  function deferRender() {
    if (held) held.missed = true;
    return !!held;
  }

  /* Calls done() only after the button was held for the whole time and then let go on the button. */
  function holdButton(label, done) {
    var idle = 'Hold ' + HOLD_SECONDS + ' seconds to ' + label;
    var fill = h('span', { class: 'hold-fill', 'aria-hidden': 'true' });
    var words = h('span', { class: 'hold-words' }, idle);
    var btn = h('button', { type: 'button', class: 'btn danger-quiet hold' }, fill, words);
    var timer = null, started = 0;

    function full() { return performance.now() - started >= HOLD_SECONDS * 1000; }
    function tick() {
      var passed = (performance.now() - started) / 1000;
      fill.style.width = Math.min(100, passed / HOLD_SECONDS * 100) + '%';
      words.textContent = full() ? 'Let go to continue' : 'Keep holding… ' + Math.ceil(HOLD_SECONDS - passed) + ' seconds';
    }
    function start() {
      if (timer || held) return;
      held = { missed: false };
      started = performance.now();
      timer = setInterval(tick, 200);
      tick();
      window.addEventListener('blur', cancel);
      window.addEventListener('hashchange', cancel);
      document.addEventListener('visibilitychange', cancel);
    }
    function stop(letGo) {
      if (!timer) return;
      var complete = letGo && full(), missed = held.missed;
      clearInterval(timer); timer = null; held = null;
      window.removeEventListener('blur', cancel);
      window.removeEventListener('hashchange', cancel);
      document.removeEventListener('visibilitychange', cancel);
      fill.style.width = '0';
      words.textContent = idle;
      if (missed) FP.render();
      if (complete) done();
      else ui.toast('Nothing was erased. Hold the button for the full ' + HOLD_SECONDS + ' seconds.');
    }
    function cancel() { stop(false); }
    function isKey(e) { return e.key === ' ' || e.key === 'Enter'; }

    btn.addEventListener('pointerdown', function (e) { if (e.button === 0) start(); });
    btn.addEventListener('pointerup', function () { stop(true); });
    btn.addEventListener('pointercancel', cancel);
    btn.addEventListener('pointerleave', cancel);
    /* A finger that slides off the button does not count as leaving it, so check where it is. */
    btn.addEventListener('pointermove', function (e) {
      var box = btn.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) cancel();
    });
    btn.addEventListener('keydown', function (e) { if (isKey(e)) { e.preventDefault(); if (!e.repeat) start(); } });
    btn.addEventListener('keyup', function (e) { if (isKey(e)) { e.preventDefault(); stop(true); } });
    btn.addEventListener('blur', cancel);
    btn.addEventListener('contextmenu', function (e) { e.preventDefault(); }); // a long press on a phone
    return btn;
  }

  /* ---- overview ---- */
  /* A year's income and expenses, one bar each. Both years share one scale, so their lengths compare. */
  function yearBars(s, scale) {
    function flow(label, money, cls) {
      return h('div', { class: 'flow' },
        h('span', {}, label),
        h('span', { class: 'flow-money' }, fmt.whole(money)),
        h('span', { class: 'flow-track', 'aria-hidden': 'true' }, h('span', { class: cls, style: 'width:' + (Math.max(money, 0) / scale * 100) + '%' })));
    }
    return h('div', { class: 'year-row' }, h('h2', {}, s.year), flow('Income', s.income, 'c-in'), flow('Expenses', s.expense, 'c-out'));
  }

  function headline(s, prev) {
    var add2 = h('div', { class: 'head-actions' },
      button('Add income', '', function () { FP.forms.open('income'); }),
      button('Add expense', '', function () { FP.forms.open('expense'); }));
    if (!s.income && !s.expense) {
      return h('section', { class: 'summary' }, h('div', { class: 'summary-top' },
        h('h2', { class: 'summary-title' }, store.hasRecords() ? 'Nothing entered for ' + s.year : 'Nothing entered yet'), add2));
    }
    var short = s.balance < 0;
    var scale = Math.max(s.income, s.expense, prev ? prev.income : 0, prev ? prev.expense : 0, 1);
    var change = prev && (prev.income || prev.expense) ? s.balance - prev.balance : null;
    return h('section', { class: 'summary' + (short ? ' is-short' : '') },
      h('div', { class: 'summary-top' },
        h('div', {},
          h('h2', { class: 'summary-title' }, (short ? 'Short in ' : 'Left over in ') + s.year),
          h('p', { class: 'figure' }, fmt.whole(Math.abs(s.balance))),
          h('p', { class: 'figure-notes' },
            s.acres ? h('span', {}, fmt.money(Math.abs(s.balance) / s.acres) + ' an acre') : h('a', { href: '#settings' }, 'Enter acres to see it per acre'),
            change === null ? null : h('span', {}, fmt.whole(Math.abs(change)) + (change < 0 ? ' worse than ' : ' better than ') + prev.year))),
        add2),
      yearBars(s, scale), change === null ? null : yearBars(prev, scale));
  }

  /* A tap on a row opens the entries behind it. */
  function showEntries(kind, filters) {
    return function () {
      if (kind === 'expense') state.costs = Object.assign({ q: '', category: '', party: '', crop: '', group: 'list' }, filters);
      else state.sales = Object.assign({ q: '', type: '', party: '', item: '', group: 'list' }, filters);
      state.view[kind] = 'year';
      location.hash = kind === 'expense' ? '#expenses' : '#income';
    };
  }

  /* The five largest, and the rest together. */
  function largest(rows, restName, restGo) {
    rows.sort(function (a, b) { return b.money - a.money; });
    if (rows.length <= 6) return rows;
    var rest = rows.slice(5);
    return rows.slice(0, 5).concat([{ name: rest.length + ' more ' + restName, money: rest.reduce(function (t, r) { return t + r.money; }, 0), go: restGo }]);
  }

  function ranked(title, rows, cls, none, foot) {
    var max = Math.max.apply(null, rows.map(function (r) { return r.money; }).concat([1]));
    return h('section', { class: 'panel' }, h('h2', {}, title),
      !rows.length ? h('p', {}, none) : h('ul', { class: 'ranked' }, rows.map(function (r) {
        return h('li', {}, h('button', { type: 'button', onclick: r.go, title: r.more || null },
          h('span', { class: 'who' }, r.name), h('span', { class: 'much' }, fmt.whole(r.money)),
          h('span', { class: 'track', 'aria-hidden': 'true' }, h('span', { class: cls, style: 'width:' + (Math.max(r.money, 0) / max * 100) + '%' })),
          r.note ? h('span', { class: 'note' }, r.note) : null));
      })),
      foot ? h('p', { class: 'muted foot' }, foot) : null);
  }

  /* One row for each crop sold by the bushel, then one for each other kind of income. */
  function sources(s) {
    var rows = s.commodities.map(function (c) {
      return { name: c.item, money: c.money, bushels: c.bushels, avg: c.avg, filter: c.item === 'Unnamed' ? {} : { item: c.item } };
    });
    Object.keys(FP.INCOME_TYPES).forEach(function (t) {
      var money = (s.byType[t] || 0) - (t === 'grain' ? s.grainMoney : 0);
      if (money > 0.005) rows.push({ name: t === 'grain' ? 'Other grain sales' : FP.INCOME_TYPES[t], money: money, filter: { type: t } });
    });
    return rows;
  }

  function cameFrom(s) {
    var rows = sources(s).map(function (c) {
      return { name: c.name, money: c.money, go: showEntries('income', c.filter),
        note: c.bushels ? fmt.money(c.avg) + '/bu' : '', more: c.bushels ? fmt.num(Math.round(c.bushels)) + ' bushels sold' : '' };
    });
    return ranked('Where it came from', largest(rows, 'sources', showEntries('income', {})), 'c-in', 'No income entered for ' + s.year + '.',
      s.bushels ? fmt.num(Math.round(s.bushels)) + ' bushels sold' + (s.acres ? ', ' + fmt.num(Math.round(s.bushels / s.acres * 10) / 10) + ' an acre.' : '.') : '');
  }

  function wentTo(s) {
    var rows = s.categories.map(function (c) {
      return { name: c.item, money: c.money, go: showEntries('expense', { category: c.item }),
        note: s.acres ? fmt.money(c.money / s.acres) + '/ac' : '' };
    });
    return ranked('Where it went', largest(rows, 'categories', showEntries('expense', {})), 'c-out', 'No expenses entered for ' + s.year + '.',
      s.expense && s.bushels ? 'All expenses come to ' + fmt.money(s.expense / s.bushels) + ' for each bushel sold.' : '');
  }

  function monthly(s) {
    if (!s.income && !s.expense) {
      return h('section', { class: 'panel by-month' }, h('h2', {}, 'Month by month'), h('p', {}, 'Nothing entered for ' + s.year + ' yet.'));
    }
    var max = Math.max.apply(null, s.months.map(function (m) { return Math.max(m.income, m.expense); }).concat([1]));
    var step = Math.pow(10, Math.floor(Math.log10(max)));
    if (max / step < 2) step /= 4; else if (max / step < 5) step /= 2;
    var top = Math.ceil(max / step) * step;
    var lines = [];
    for (var v = 0; v <= top + 1e-6; v += step) lines.push(v);
    function short(n) { return n >= 1e6 ? '$' + +(n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'k' : '$' + Math.round(n); }
    var tip = h('div', { class: 'tip', hidden: true, role: 'status' });
    function show(i, col) {
      var m = s.months[i];
      tip.textContent = '';
      add(tip, [h('strong', {}, MONTHS[i] + ' ' + s.year),
        h('div', {}, h('i', { class: 'swatch c-in' }), fmt.money(m.income), ' income'),
        h('div', {}, h('i', { class: 'swatch c-out' }), fmt.money(m.expense), ' expenses')]);
      tip.hidden = false;
      tip.style.left = Math.min(Math.max(col.offsetLeft + col.offsetWidth / 2, 90), col.parentNode.offsetWidth - 90) + 'px';
    }
    return h('section', { class: 'panel by-month' },
      h('h2', {}, 'Month by month'),
      h('p', { class: 'legend' }, h('span', {}, h('i', { class: 'swatch c-in' }), 'Income'), h('span', {}, h('i', { class: 'swatch c-out' }), 'Expenses')),
      h('div', { class: 'chart' },
        h('div', { class: 'grid', 'aria-hidden': 'true' }, lines.map(function (v) {
          return h('div', { class: 'gridline', style: 'bottom:' + (v / top * 100) + '%' }, h('span', {}, short(v)));
        })),
        h('div', { class: 'cols' }, s.months.map(function (m, i) {
          return h('div', { class: 'col', tabindex: '0', 'aria-label': MONTHS[i] + ': income ' + fmt.money(m.income) + ', expenses ' + fmt.money(m.expense),
            onpointerenter: function (e) { show(i, e.currentTarget); }, onfocus: function (e) { show(i, e.currentTarget); },
            onpointerleave: function () { tip.hidden = true; }, onblur: function () { tip.hidden = true; } },
            h('div', { class: 'bars' },
              h('span', { class: 'bar c-in', style: 'height:' + (m.income / top * 100) + '%' }),
              h('span', { class: 'bar c-out', style: 'height:' + (m.expense / top * 100) + '%' })),
            h('span', { class: 'month' }, h('b', {}, MONTHS[i].charAt(0)), h('em', {}, MONTHS[i].slice(1))));
        })),
        tip),
      h('details', {}, h('summary', {}, 'Show as a table'),
        h('table', { class: 'key' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Month'), h('th', { class: 'num' }, 'Income'), h('th', { class: 'num' }, 'Expenses'))),
          h('tbody', {}, s.months.map(function (m, i) {
            return h('tr', {}, h('th', { scope: 'row' }, MONTHS[i]), h('td', { class: 'num' }, fmt.money(m.income)), h('td', { class: 'num' }, fmt.money(m.expense)));
          })))),
      basis() === 'crop' ? h('p', { class: 'muted' }, 'Expenses paid before this year for this crop show in January.') : null);
  }

  /* A closed section that stays as it was left when the screen is redrawn. */
  function icon(d) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
    return svg;
  }

  function printButton(y) {
    var el = h('button', { type: 'button', id: 'print', class: 'btn print', title: 'Print the ' + y + ' year-end report', onclick: function () { FP.report.print(y); } },
      icon('M7 9V3h10v6M7 18H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M7 14h10v7H7Z'), h('span', {}, 'Print report'));
    el.disabled = !entries('income', y).length && !entries('expense', y).length;
    return el;
  }

  /* The bell holds what needs a look, so the overview itself stays clear. */
  function bell(s) {
    var n = s.needsLook.length;
    var label = n ? n + (n === 1 ? ' entry needs a look' : ' entries need a look') : 'Nothing needs a look';
    return h('button', { type: 'button', id: 'bell', class: 'bell', 'aria-label': label, title: label, onclick: function () { lookDialog(s); } },
      icon('M4 17c1-1 2-2.5 2-7a6 6 0 0 1 12 0c0 4.5 1 6 2 7ZM10 20.5a2.2 2.2 0 0 0 4 0'), n ? h('span', { class: 'bell-count', 'aria-hidden': 'true' }, n) : null);
  }

  function lookDialog(s) {
    ui.dialog('Needs a look in ' + s.year, function (body, close) {
      add(body, [s.needsLook.length
        ? h('ul', { class: 'rows' }, s.needsLook.map(function (x) {
          var r = store.data.records[x.id];
          return h('li', {}, h('button', { type: 'button', class: 'row', onclick: function () { close(); FP.forms.open(r.kind, r); } },
            h('span', {}, h('strong', {}, r.item || r.party), ' ', h('span', { class: 'muted' }, [r.party, fmt.date(r.date)].filter(Boolean).join(', '))),
            h('span', { class: 'flag' }, x.why)));
        }))
        : h('p', {}, 'Nothing needs a look in ' + s.year + '.')]);
    });
  }

  function overview(main) {
    var y = year();
    var s = FP.summary(store.data, y, basis());
    var prev = yearList().indexOf(y - 1) >= 0 ? FP.summary(store.data, y - 1, basis()) : null;
    var any = s.income || s.expense;
    var farm = FP.setting(store.data, 'farmName', '') || 'Farm Pro';
    add(main, [h('div', { class: 'home' },
      h('div', { class: 'page-head' }, h('h1', {}, farm + ' ' + y), h('div', { class: 'head-tools' }, printButton(y), bell(s))),
      h('div', { class: 'home-body' },
        h('div', { class: 'dash' }, headline(s, prev), any ? [monthly(s), cameFrom(s), wentTo(s)] : null),
        store.hasRecords() ? null
          : h('p', {}, 'Bring in your spreadsheets or a backup under ', h('a', { href: '#settings' }, 'Settings'), '.'),
        basis() === 'crop' ? h('p', { class: 'muted' }, 'Expenses are counted in their crop year. Change this in Settings.') : null))]);
  }

  /* ---- lists ---- */
  function options(values, all, current, onchange, id) {
    var el = h('select', { id: id, 'aria-label': all, onchange: function (e) { onchange(e.target.value); } },
      h('option', { value: '' }, all), values.map(function (v) { return h('option', { value: v[0] }, v[1]); }));
    el.value = current;
    return el;
  }
  function distinct(list, key) {
    var set = {};
    list.forEach(function (r) { if (r[key]) set[r[key]] = 1; });
    return Object.keys(set).sort().map(function (v) { return [v, v]; });
  }
  function matches(r, q) {
    return !q || [r.item, r.party, r.notes, r.category, r.crop, r.field, r.by, r.total].join(' ').toLowerCase().indexOf(q.toLowerCase()) >= 0;
  }
  function segmented(current, choices, onpick) {
    return h('div', { class: 'segmented', role: 'group', 'aria-label': 'Show as' }, choices.map(function (c) {
      return h('button', { type: 'button', id: 'seg-' + c[0], 'aria-pressed': String(current === c[0]), onclick: function () { onpick(c[0]); } }, c[1]);
    }));
  }

  function grouped(list, key, label, qtyHead) {
    var g = {};
    list.forEach(function (r) {
      var k = key(r) || '(blank)';
      var row = g[k] = g[k] || { k: k, n: 0, money: 0, qty: 0, units: {} };
      row.n++; row.money += r.total || 0; row.qty += r.qty || 0; row.units[r.unit || ''] = 1;
    });
    var rows = Object.keys(g).map(function (k) { return g[k]; }).sort(function (a, b) { return b.money - a.money; });
    return h('table', { class: 'key' },
      h('thead', {}, h('tr', {}, h('th', {}, label), h('th', { class: 'num' }, 'Entries'), qtyHead ? h('th', { class: 'num' }, 'Quantity') : null, h('th', { class: 'num' }, 'Total'))),
      h('tbody', {}, rows.map(function (r) {
        var units = Object.keys(r.units);
        return h('tr', {}, h('th', { scope: 'row' }, r.k), h('td', { class: 'num' }, r.n),
          qtyHead ? h('td', { class: 'num' }, units.length === 1 && r.qty ? fmt.num(r.qty) + ' ' + units[0] : 'mixed units') : null,
          h('td', { class: 'num' }, fmt.money(r.money)));
      })));
  }

  function records(kind, list) {
    var cost = kind === 'expense';
    return h('table', { class: 'records' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, cost ? 'Product' : 'Item'), h('th', {}, cost ? 'Supplier' : 'Buyer'),
        h('th', { class: 'num' }, 'Quantity'), h('th', { class: 'num' }, '$ per unit'), h('th', { class: 'num' }, 'Total'), h('th', {}, cost ? 'Category' : 'Kind'))),
      h('tbody', {}, list.map(function (r) {
        function go() { FP.forms.open(kind, store.data.records[r.id]); }
        return h('tr', { onclick: go },
          h('td', { class: 'd' }, fmt.date(r.date)),
          h('td', { class: 'i' }, h('button', { type: 'button', class: 'linkish', onclick: function (e) { e.stopPropagation(); go(); } }, r.item || '(no name)')),
          h('td', { class: 'p' }, r.party),
          h('td', { class: 'num q' }, r.qty ? fmt.num(r.qty) + ' ' + r.unit : ''),
          h('td', { class: 'num u' }, r.qty && r.total ? fmt.money(r.total / r.qty) : ''),
          h('td', { class: 'num t' }, r.total ? fmt.money(r.total) : h('span', { class: 'flag' }, 'No amount')),
          h('td', { class: 'c' }, cost ? r.category : FP.INCOME_TYPES[r.type]));
      })));
  }

  function viewToggle(kind, y) {
    return h('div', {}, segmented(state.view[kind], [['year', y + ' entries'], ['history', 'Price history']],
      function (v) { state.view[kind] = v; FP.render(); }));
  }

  /* ---- price history: what was paid, or received, for one thing across the years ---- */
  /* Inputs billed by the acre usually list the same land on every bill, so two such bills cannot be averaged. */
  var SEASON_BILLED = ['Seed', 'Seed treatment', 'Fertilizer', 'Chemical', 'Crop inputs (mixed invoice)'];

  function historyView(main, kind) {
    var cost = kind === 'expense';
    var f = state.history[kind];
    var all = FP.list(store.data, kind).filter(function (r) { return r.date; });
    function typeOf(r) { return cost ? r.category : r.type; }
    function nameKey(r) { return (r.item || '').trim().toLowerCase(); }

    var types = {};
    all.forEach(function (r) { types[typeOf(r)] = cost ? r.category : FP.INCOME_TYPES[r.type]; });
    var usual = cost ? 'Chemical' : 'grain';
    if (!types[f.type]) f.type = types[usual] ? usual : Object.keys(types).sort()[0] || '';
    var ofType = all.filter(function (r) { return typeOf(r) === f.type; });
    var names = {};
    ofType.forEach(function (r) { if (nameKey(r) && !names[nameKey(r)]) names[nameKey(r)] = r.item.trim(); });
    if (!names[f.product]) f.product = '';

    var out = h('div', {});
    function fill() {
      var rows = ofType.filter(function (r) {
        return (!f.product || nameKey(r) === f.product) && (!f.from || r.date >= f.from) && (!f.to || r.date <= f.to);
      }).sort(byDate);
      out.textContent = '';
      if (!rows.length) return out.appendChild(h('p', {}, all.length ? 'Nothing between those dates.' : 'Nothing entered yet.'));

      var years = {}, lines = {};
      rows.forEach(function (r) {
        var y = r.date.slice(0, 4);
        years[y] = (years[y] || 0) + (r.total || 0);
        /* An entry named only "Chemical" is a whole-season bill, not a product: it has no unit price. */
        if (!r.qty || !r.total || (cost && nameKey(r) === f.type.toLowerCase())) return;
        var unit = (r.unit || '').trim(), k = nameKey(r) + '|' + unit.toLowerCase();
        var line = lines[k] = lines[k] || { name: names[nameKey(r)] || '(no name)', unit: unit, years: {} };
        var c = line.years[y] = line.years[y] || { money: 0, qty: 0, n: 0 };
        c.money += r.total; c.qty += r.qty; c.n++;
      });
      var cols = Object.keys(years).sort();
      var acres = cols.map(function (y) { return FP.num(FP.setting(store.data, 'acres:' + y, null)); });
      add(out, [
        h('h2', {}, cost ? 'Price paid per unit' : 'Price received per unit'),
        h('div', { class: 'scroll-x' }, h('table', { class: 'key prices' },
          h('thead', {}, h('tr', {}, h('th', {}, cost ? 'Product' : 'Item'), h('th', {}, 'Per'),
            cols.map(function (y) { return h('th', { class: 'num' }, y); }))),
          h('tbody', {}, Object.keys(lines).sort().map(function (k) {
            var line = lines[k];
            return h('tr', {}, h('th', { scope: 'row' }, line.name), h('td', {}, line.unit || 'each'),
              cols.map(function (y) {
                var c = line.years[y];
                if (!c) return h('td', { class: 'num' }, '–');
                var several = cost && c.n > 1 && /^ac(res?)?$/i.test(line.unit) && SEASON_BILLED.indexOf(f.type) >= 0;
                return h('td', { class: 'num' }, several ? 'see below' : fmt.money(c.money / c.qty));
              }));
          })),
          h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', colspan: 2 }, cost ? 'Total paid' : 'Total received'),
            cols.map(function (y) { return h('td', { class: 'num' }, fmt.whole(years[y])); })),
            cost && acres.some(Boolean) ? h('tr', {}, h('th', { scope: 'row', colspan: 2 }, 'Per acre farmed'),
              cols.map(function (y, i) { return h('td', { class: 'num' }, acres[i] ? fmt.money(years[y] / acres[i]) : '–'); })) : null))),
        h('h2', {}, cost ? 'Each purchase' : 'Each sale'),
        records(kind, rows)
      ]);
    }

    function labelled(label, control) { return h('label', { class: 'field' }, h('span', {}, label), control); }
    function choose(key, id, choices) {
      var el = h('select', { id: id, onchange: function (e) { f[key] = e.target.value; if (key === 'type') f.product = ''; FP.render(); } },
        choices.map(function (c) { return h('option', { value: c[0] }, c[1]); }));
      el.value = f[key];
      return el;
    }
    function day(key, id) {
      return h('input', { id: id, type: 'date', value: f[key], onchange: function (e) { f[key] = e.target.value; fill(); } });
    }
    var typeChoices = Object.keys(types).sort().map(function (t) { return [t, types[t]]; });
    var nameChoices = [['', 'All']].concat(Object.keys(names).sort().map(function (k) { return [k, names[k]]; }));

    add(main, [
      head('Price history', button(cost ? 'Add expense' : 'Add income', 'primary', function () { FP.forms.open(kind); })),
      viewToggle(kind, year()),
      h('div', { class: 'filters' },
        labelled(cost ? 'Type' : 'Kind', choose('type', 'h-type', typeChoices)),
        labelled(cost ? 'Product' : 'Crop or item', choose('product', 'h-product', nameChoices)),
        labelled('From date', day('from', 'h-from')),
        labelled('To date', day('to', 'h-to'))),
      cost && names[f.type.toLowerCase()] ? h('p', { class: 'muted' },
        'Entries named only “' + f.type + '” don’t say which product, so they have no unit price. They are in the totals. Tap one below to enter the product’s name, quantity and unit.') : null,
      cost && f.type === 'Chemical' && all.some(function (r) { return r.category === 'Crop inputs (mixed invoice)'; })
        ? h('p', { class: 'muted' }, 'Chemical bought on mixed crop-input invoices is not counted here.') : null,
      out
    ]);
    fill();
  }

  function listView(main, kind) {
    if (state.view[kind] === 'history') return historyView(main, kind);
    var cost = kind === 'expense';
    var f = cost ? state.costs : state.sales;
    var y = year();
    var counted = cost ? basis() : 'paid';
    var all = entries(kind, y);
    var out = h('div', {});
    var shown = [];

    function fill() {
      shown = all.filter(function (r) {
        return matches(r, f.q) && (cost
          ? (!f.category || r.category === f.category) && (!f.party || r.party === f.party) && (!f.crop || r.crop === f.crop)
          : (!f.type || r.type === f.type) && (!f.party || r.party === f.party) && (!f.item || r.item === f.item));
      });
      out.textContent = '';
      var acres = FP.num(FP.setting(store.data, 'acres:' + y, null));
      var total = sum(shown);
      out.appendChild(h('p', { class: 'tally ' + kind }, h('strong', {}, fmt.money(total)), ' across ' + shown.length + (shown.length === 1 ? ' entry' : ' entries') +
        (cost && acres ? ', ' + fmt.money(total / acres) + ' an acre' : '')));
      if (!shown.length) return out.appendChild(h('p', {}, all.length ? 'Nothing matches. Clear the search or filters.' : 'Nothing entered for ' + y + ' yet.'));
      var table;
      if (f.group === 'list') table = records(kind, shown);
      else if (cost) {
        table = f.group === 'category' ? grouped(shown, function (r) { return r.category; }, 'Category')
          : f.group === 'party' ? grouped(shown, function (r) { return r.party; }, 'Supplier')
            : grouped(shown, function (r) { return r.item; }, 'Product', true);
      } else {
        table = f.group === 'party' ? grouped(shown, function (r) { return r.party; }, 'Buyer')
          : grouped(shown, function (r) { return r.item; }, 'Item', true);
      }
      out.appendChild(table);
    }

    function filter(key) { return function (v) { f[key] = v; fill(); }; }
    add(main, [
      head(cost ? 'Expenses ' + y : 'Income ' + y,
        button(cost ? 'Add expense' : 'Add income', 'primary', function () { FP.forms.open(kind); })),
      viewToggle(kind, y),
      h('div', { class: 'filters' },
        h('input', { type: 'search', id: 'search', placeholder: 'Search', 'aria-label': 'Search', value: f.q, oninput: function (e) { filter('q')(e.target.value); } }),
        cost ? [options(distinct(all, 'category'), 'All categories', f.category, filter('category'), 'f-category'),
          options(distinct(all, 'party'), 'All suppliers', f.party, filter('party'), 'f-party'),
          options(distinct(all, 'crop'), 'All crops', f.crop, filter('crop'), 'f-crop')]
          : [options(Object.keys(FP.INCOME_TYPES).map(function (k) { return [k, FP.INCOME_TYPES[k]]; }), 'All kinds', f.type, filter('type'), 'f-type'),
            options(distinct(all, 'party'), 'All buyers', f.party, filter('party'), 'f-party'),
            options(distinct(all, 'item'), 'All crops and items', f.item, filter('item'), 'f-item')]),
      segmented(f.group, cost ? [['list', 'Each entry'], ['category', 'By category'], ['party', 'By supplier'], ['item', 'By product']]
        : [['list', 'Each entry'], ['party', 'By buyer'], ['item', 'By crop or item']], function (g) { f.group = g; FP.render(); }),
      cost && counted === 'crop' ? h('p', { class: 'muted' }, 'Showing expenses for the ' + y + ' crop year. Change this in Settings.') : null,
      out
    ]);
    fill();
  }

  /* ---- yields (stored as 'bin' records, so older backups still load) ---- */
  function yields(main) {
    var y = year();
    var rows = FP.list(store.data, 'bin').filter(function (r) { return r.year === y; })
      .sort(function (a, b) { return a.item.localeCompare(b.item, undefined, { numeric: true }); });
    add(main, [
      head('Yields ' + y, button('Add yield', 'primary', function () { FP.forms.open('bin', null, { year: y, unit: 'bu' }); })),
      !rows.length
        ? h('p', {}, 'Record what each crop or variety yielded and how much was used on the farm. The app works out what is left.')
        : h('table', { class: 'key' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Crop or variety'), h('th', { class: 'num' }, 'Harvested'), h('th', { class: 'num' }, 'Used'), h('th', { class: 'num' }, 'Net'))),
          h('tbody', {}, rows.map(function (r) {
            return h('tr', {}, h('th', { scope: 'row' }, h('button', { type: 'button', class: 'linkish', onclick: function () { FP.forms.open('bin', r); } }, r.item)),
              h('td', { class: 'num' }, fmt.num(r.total) + ' ' + r.unit), h('td', { class: 'num' }, fmt.num(r.used)),
              h('td', { class: 'num' }, fmt.num((r.total || 0) - (r.used || 0))));
          })))
    ]);
  }

  /* ---- settings ---- */
  function settings(main) {
    var thisYear = new Date().getFullYear();
    var yrs = yearList().slice();
    [thisYear, thisYear + 1].forEach(function (y) { if (yrs.indexOf(y) < 0) yrs.push(y); });
    yrs.sort(function (a, b) { return b - a; });

    var counts = h('select', { id: 'basis', onchange: function (e) { store.setSetting('basis', e.target.value); } },
      h('option', { value: 'paid' }, 'year it was paid'), h('option', { value: 'crop' }, 'crop year it is for'));
    counts.value = basis();

    var farm = h('section', { class: 'panel' }, h('h2', {}, 'Farm'),
      h('label', { class: 'field' }, h('span', {}, 'Farm name'),
        h('input', { id: 'farm-name', type: 'text', value: FP.setting(store.data, 'farmName', ''), onchange: function (e) { store.setSetting('farmName', e.target.value.trim()); } })),
      h('label', { class: 'field' }, h('span', {}, 'Your name, shown on what you enter from this computer'),
        h('input', { id: 'my-name', type: 'text', value: store.who, onchange: function (e) { store.who = e.target.value.trim(); localStorage.setItem('farmpro.me', store.who); } })),
      h('label', { class: 'field' }, h('span', {}, 'Count each expense in the'), counts),
      h('h3', {}, 'Acres farmed'),
      h('div', { class: 'acres' }, yrs.map(function (y) {
        return h('label', { class: 'field' }, h('span', {}, y),
          h('input', { id: 'acres-' + y, type: 'text', inputmode: 'decimal', value: FP.setting(store.data, 'acres:' + y, ''),
            onchange: function (e) { store.setSetting('acres:' + y, FP.num(e.target.value)); } }));
      })));

    var shownYear = year();
    function exportButton(kind, label, write) {
      var el = button(label, '', function () { write(entries(kind, shownYear)); });
      el.disabled = !entries(kind, shownYear).length;
      return el;
    }
    var reports = h('section', { class: 'panel' }, h('h2', {}, 'Reports for ' + shownYear),
      h('p', {}, 'These cover the year picked in the menu.'),
      h('h3', {}, 'Year-end report'),
      h('p', {}, 'In the print window, choose your printer, or "Save as PDF" to keep a copy.'),
      h('div', { class: 'actions start' }, printButton(shownYear)),
      h('h3', {}, 'Export CSV'),
      h('p', {}, 'For opening in a spreadsheet.'),
      h('div', { class: 'actions start' }, exportButton('expense', 'Export expenses (CSV)', exportCosts), exportButton('income', 'Export income (CSV)', exportSales)));

    var download = button('Download backup (JSON)', '', downloadBackup);
    download.disabled = !store.hasRecords();
    var files = h('section', { class: 'panel' }, h('h2', {}, 'Files'),
      h('h3', {}, 'Excel spreadsheet'),
      h('p', {}, 'Bring in the yearly income and expense spreadsheets (.xls or .xlsx). You can pick several at once. What is already here is kept.'),
      h('div', { class: 'actions start' }, button('Upload Excel spreadsheet', 'primary', pickSpreadsheets)),
      h('h3', {}, 'Backup file (JSON)'),
      h('p', {}, 'Your own copy of everything, saved on this computer. Google Drive is the everyday backup.'),
      h('div', { class: 'actions start' }, download, button('Upload backup (JSON)', '', pickBackup)));

    var erase = h('section', { class: 'panel' }, h('h2', {}, 'Erase'),
      h('p', {}, 'Removes every record, on this computer and, at the next backup, on the others.'),
      h('div', { class: 'actions start' }, holdButton('erase all records', function () {
        ui.confirm('Erase all records?', 'Download a backup file first if you may want these records again.', 'Erase everything', true).then(function (ok) {
          if (ok) store.replaceAll(Object.assign(FP.emptyData(), { settings: FP.clone(store.data.settings) }), 'erased all records');
        });
      })));

    var log = h('section', { class: 'panel' }, h('h2', {}, 'Recent changes'),
      store.data.log.length ? h('ul', { class: 'log' }, store.data.log.slice(-25).reverse().map(function (e) {
        return h('li', {}, h('span', { class: 'muted' }, fmt.when(e.t)), ' ', e.text);
      })) : h('p', { class: 'muted' }, 'No changes yet.'));

    add(main, [head('Settings'), h('div', { class: 'settings' }, reports, files, farm, FP.drive.pane(FP.render), erase, log)]);
  }

  FP.views = {
    state: state, basis: basis, entries: entries, sources: sources, year: year, yearList: yearList, setYear: setYear, pickBackup: pickBackup, pickSpreadsheets: pickSpreadsheets, downloadBackup: downloadBackup,
    deferRender: deferRender, overview: overview, income: function (m) { listView(m, 'income'); }, expenses: function (m) { listView(m, 'expense'); },
    yields: yields, settings: settings
  };
})();
