/* The year-end report: built when asked for, shown only on paper. The browser's print window
   prints it or saves it as a PDF, so nothing leaves the computer to make it. */
(function () {
  'use strict';
  var FP = window.FP, ui = FP.ui, h = ui.h, add = ui.add, fmt = ui.fmt, store = FP.store;
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function money(n) { return n < -0.005 ? '-' + fmt.money(-n) : fmt.money(Math.abs(n)); }
  function acresIn(y) { return FP.num(FP.setting(store.data, 'acres:' + y, null)); }
  function total(list) { return list.reduce(function (t, r) { return t + (r.total || 0); }, 0); }

  /* columns: [heading, is a number]; rows: arrays of cells; foot: one more row, set apart. */
  function table(columns, rows, foot) {
    function line(cells, cls) {
      return h('tr', { class: cls || null }, cells.map(function (c, i) {
        var num = columns[i][1] ? 'num' : null;
        return c && typeof c === 'object' ? h('td', { class: [num, c.cls].filter(Boolean).join(' ') }, c.text) : h('td', { class: num }, c);
      }));
    }
    return h('table', {},
      h('thead', {}, h('tr', {}, columns.map(function (c) { return h('th', { class: c[1] ? 'num' : null }, c[0]); }))),
      h('tbody', {}, rows.map(function (r) { return line(r); }), foot ? line(foot, 'total') : null));
  }

  function build(year) {
    var data = store.data, basis = FP.views.basis();
    var s = FP.summary(data, year, basis);
    var before = FP.summary(data, year - 1, basis);
    var prev = before.income || before.expense ? before : null;
    var years = prev ? [s, prev] : [s];
    var acres = acresIn(year);
    var farm = FP.setting(data, 'farmName', '') || 'Farm Pro';

    function balance(x) { return { text: money(x.balance), cls: x.balance < 0 ? 'r-out' : 'r-in' }; }
    var summary = [
      ['Income'].concat(years.map(function (x) { return { text: money(x.income), cls: 'r-in' }; })),
      ['Expenses'].concat(years.map(function (x) { return { text: money(x.expense), cls: 'r-out' }; })),
      ['Left over'].concat(years.map(balance))
    ];
    if (years.some(function (x) { return acresIn(x.year); })) {
      summary.push(['Left over per acre'].concat(years.map(function (x) { var a = acresIn(x.year); return a ? money(x.balance / a) : ''; })));
    }
    var yearColumns = years.map(function (x) { return [String(x.year), true]; });

    /* This year's sources and categories first, then any that only the year before had. */
    function together(now, then) {
      var names = now.map(function (r) { return r.name; });
      then.forEach(function (r) { if (names.indexOf(r.name) < 0) names.push(r.name); });
      function find(list, name) { return list.filter(function (r) { return r.name === name; })[0]; }
      return names.map(function (n) { return { name: n, now: find(now, n), then: find(then, n) }; });
    }
    function byMoney(a, b) { return b.money - a.money; }
    var sources = together(FP.views.sources(s).sort(byMoney), prev ? FP.views.sources(prev).sort(byMoney) : []);
    function categories(x) { return x.categories.filter(function (c) { return c.money; }).map(function (c) { return { name: c.item, money: c.money }; }); }
    var cats = together(categories(s), prev ? categories(prev) : []);

    var income = FP.views.entries('income', year), expenses = FP.views.entries('expense', year);
    var harvest = FP.list(data, 'bin').filter(function (r) { return r.year === year; })
      .sort(function (a, b) { return a.item.localeCompare(b.item, undefined, { numeric: true }); });
    function oldest(list) { return list.slice().reverse(); }
    function quantity(r) { return r.qty === null || r.qty === undefined ? '' : fmt.num(r.qty) + (r.unit ? ' ' + r.unit : ''); }

    var el = h('div', { id: 'report' });
    add(el, [
      h('h1', {}, farm + ' ' + year + ' year-end report'),
      h('p', { class: 'r-sub' }, 'Printed ' + fmt.date(fmt.today()) + '. Expenses are counted in the ' +
        (basis === 'crop' ? 'crop year they are for.' : 'year they were paid.') + (acres ? ' ' + fmt.num(acres) + ' acres farmed.' : '')),

      h('h2', {}, 'Summary'),
      table([['', false]].concat(yearColumns), summary),

      h('h2', {}, 'Income by source'),
      table([['Source', false], ['Bushels', true], ['Average price', true]].concat(yearColumns),
        sources.map(function (r) {
          var c = r.now || {};
          return [r.name, c.bushels ? fmt.num(Math.round(c.bushels)) : '', c.bushels ? money(c.avg) : '']
            .concat(years.map(function (x, i) { var v = i ? r.then : r.now; return v ? money(v.money) : ''; }));
        }),
        ['Total income', s.bushels ? fmt.num(Math.round(s.bushels)) : '', ''].concat(years.map(function (x) { return money(x.income); }))),

      h('h2', {}, 'Expenses by category'),
      table([['Category', false], ['Per acre', true]].concat(yearColumns),
        cats.map(function (r) {
          return [r.name, r.now && acres ? money(r.now.money / acres) : '']
            .concat(years.map(function (x, i) { var v = i ? r.then : r.now; return v ? money(v.money) : ''; }));
        }),
        ['Total expenses', acres ? money(s.expense / acres) : ''].concat(years.map(function (x) { return money(x.expense); }))),

      h('h2', {}, 'Month by month'),
      table([['Month', false], ['Income', true], ['Expenses', true], ['Difference', true]],
        s.months.map(function (m, i) { return [MONTHS[i], money(m.income), money(m.expense), money(m.income - m.expense)]; }),
        ['Year', money(s.income), money(s.expense), money(s.balance)]),

      harvest.length ? [h('h2', {}, 'Yields'),
        table([['Crop or variety', false], ['Harvested', true], ['Used', true], ['Net', true]],
          harvest.map(function (r) { return [r.item, fmt.num(r.total) + ' ' + r.unit, fmt.num(r.used), fmt.num((r.total || 0) - (r.used || 0))]; }))] : null,

      s.needsLook.length ? [h('h2', {}, 'Needs a look'),
        table([['Date', false], ['Entry', false], ['Why', false]],
          s.needsLook.map(function (x) { var r = data.records[x.id]; return [fmt.date(r.date), [r.item, r.party].filter(Boolean).join(', '), x.why]; }))] : null,

      h('h2', { class: 'r-newpage' }, 'Every income entry'),
      table([['Date', false], ['Item', false], ['Buyer', false], ['Quantity', true], ['Amount', true]],
        oldest(income).map(function (r) { return [fmt.date(r.date), r.item || FP.INCOME_TYPES[r.type], r.party, quantity(r), money(r.total || 0)]; }),
        ['Total', '', '', '', money(total(income))]),

      h('h2', {}, 'Every expense entry'),
      table([['Date', false], ['Product', false], ['Supplier', false], ['Category', false], ['Quantity', true], ['Amount', true]],
        oldest(expenses).map(function (r) { return [fmt.date(r.date), r.item, r.party, r.category, quantity(r), money(r.total || 0)]; }),
        ['Total', '', '', '', '', money(total(expenses))])
    ]);
    return el;
  }

  function print(year) {
    var old = document.getElementById('report');
    if (old) old.remove();
    var el = build(year);
    var title = document.title;
    document.body.appendChild(el);
    document.body.classList.add('printing');
    /* The title is what "Save as PDF" offers as the file name. */
    document.title = el.querySelector('h1').textContent;
    window.addEventListener('afterprint', function () {
      document.title = title;
      document.body.classList.remove('printing');
      el.remove();
    }, { once: true });
    window.print();
  }

  FP.report = { print: print };
})();
