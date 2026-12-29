/* Add and edit windows for expenses, income and bins. */
(function () {
  'use strict';
  var FP = window.FP, ui = FP.ui, h = ui.h, add = ui.add, fmt = ui.fmt, store = FP.store;

  /* Values already used, most used first, to offer while typing. */
  function used(kind, key) {
    var count = {};
    FP.list(store.data, kind).forEach(function (r) { if (r[key]) count[r[key]] = (count[r[key]] || 0) + 1; });
    return Object.keys(count).sort(function (a, b) { return count[b] - count[a]; });
  }

  function field(label, control, wide) {
    return h('label', { class: 'field' + (wide ? ' wide' : '') }, h('span', {}, label), control);
  }
  function input(name, value, attrs) {
    return h('input', Object.assign({ name: name, type: 'text', value: value === null || value === undefined ? '' : value, autocomplete: 'off' }, attrs || {}));
  }
  function suggest(name, value, options, attrs) {
    var id = 'dl-' + name;
    return [input(name, value, Object.assign({ list: id }, attrs || {})),
      h('datalist', { id: id }, options.map(function (o) { return h('option', { value: o }); }))];
  }
  function choose(name, value, options) {
    var el = h('select', { name: name }, options.map(function (o) { return h('option', { value: o[0] }, o[1]); }));
    el.value = value;
    return el;
  }
  function number(name, value, attrs) {
    return input(name, value, Object.assign({ inputmode: 'decimal' }, attrs || {}));
  }

  var NUMBERS = { qty: 1, total: 1, price: 1, weight: 1, protein: 1, dockage: 1, cropYear: 1, year: 1, used: 1 };

  function readForm(form, kind) {
    var rec = {}, bad = '';
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name) return;
      var v = el.value.trim();
      var isNumber = NUMBERS[el.name] && !(kind === 'bin' && el.name === 'item');
      if (isNumber && v !== '' && FP.num(v) === null) bad = el.closest('label').firstChild.textContent + ' needs to be a number.';
      rec[el.name] = isNumber ? FP.num(v) : v;
    });
    return { rec: rec, bad: bad };
  }

  function open(kind, rec, options) {
    var editing = !!(rec && rec.id);
    var r = Object.assign({ date: fmt.today(), unit: kind === 'income' ? 'bu' : '', category: 'Other', type: 'grain', year: Number(fmt.today().slice(0, 4)) }, options || {}, rec || {});
    var noun = kind === 'expense' ? 'expense' : kind === 'income' ? 'income' : 'bin count';

    ui.dialog((editing ? 'Edit ' : 'Add ') + noun, function (body, close) {
      var perUnit = h('p', { class: 'muted per-unit', 'aria-live': 'polite' });
      var error = h('p', { class: 'form-error', role: 'alert' });
      var fields;

      if (kind === 'expense') {
        fields = [
          field('Date paid', input('date', r.date, { type: 'date', required: true })),
          field('Category', choose('category', r.category, FP.CATEGORIES.map(function (c) { return [c, c]; }))),
          field('Product or service', suggest('item', r.item, used('expense', 'item'), { required: true }), true),
          field('Supplier', suggest('party', r.party, used('expense', 'party')), true),
          field('Quantity', number('qty', r.qty)),
          field('Unit', suggest('unit', r.unit, used('expense', 'unit'))),
          field('Total $', number('total', r.total)),
          field('Crop', suggest('crop', r.crop, used('expense', 'crop'))),
          field('For crop year', number('cropYear', r.cropYear, { placeholder: 'Same as date' })),
          field('Field or location', suggest('field', r.field, used('expense', 'field'))),
          field('Notes', input('notes', r.notes), true)
        ];
      } else if (kind === 'income') {
        fields = [
          field('Date', input('date', r.date, { type: 'date', required: true })),
          field('Kind of income', choose('type', r.type, Object.keys(FP.INCOME_TYPES).map(function (k) { return [k, FP.INCOME_TYPES[k]]; }))),
          field('Buyer or payer', suggest('party', r.party, used('income', 'party'), { required: true }), true),
          field('Crop or item', suggest('item', r.item, used('income', 'item'), { required: true }), true),
          field('Quantity', number('qty', r.qty)),
          field('Unit', suggest('unit', r.unit, ['bu', 'bales', 'tonne', 'acres'])),
          field('Cheque total $', number('total', r.total)),
          field('Contract price $', number('price', r.price)),
          field('Bushel weight (lb)', number('weight', r.weight)),
          field('Protein %', number('protein', r.protein)),
          field('Dockage %', number('dockage', r.dockage)),
          field('Notes', input('notes', r.notes), true)
        ];
      } else {
        fields = [
          field('Year', number('year', r.year, { required: true })),
          field('Unit', suggest('unit', r.unit, ['bu', 'bales', 'tonne'])),
          field('Crop or variety', suggest('item', r.item, used('bin', 'item').concat(['Barley 1', 'Canola 1', 'Oats 1', 'Wheat 1', 'Silage', 'Straw', 'Hay bales']), { required: true }), true),
          field('Total harvested', number('total', r.total)),
          field('Used on the farm', number('used', r.used)),
          field('Notes', input('notes', r.notes), true)
        ];
      }

      var form = h('form', { class: 'form', novalidate: true }, fields, perUnit, error);

      /* By name, because form.elements.item is a built-in method, not the field called "item". */
      function el(name) { return form.elements.namedItem(name); }

      function showPerUnit() {
        if (kind === 'bin') return;
        var q = FP.num(el('qty').value), t = FP.num(el('total').value), u = el('unit').value.trim();
        perUnit.textContent = q && t ? fmt.money(t / q) + ' per ' + (u || 'unit') : '';
      }
      form.addEventListener('input', showPerUnit);

      /* A product bought before brings its usual supplier, unit and category with it. */
      if (kind === 'expense' && !editing) {
        el('item').addEventListener('change', function () {
          var name = el('item').value.trim().toLowerCase();
          var last = FP.list(store.data, 'expense').filter(function (e) { return e.item.toLowerCase() === name; })
            .sort(function (a, b) { return b.date.localeCompare(a.date); })[0];
          if (!last) return;
          ['party', 'unit', 'crop'].forEach(function (k) { if (!el(k).value) el(k).value = last[k] || ''; });
          if (el('category').value === 'Other') el('category').value = last.category;
        });
      }

      function save(another) {
        var out = readForm(form, kind);
        if (!out.bad) {
          if (kind !== 'bin' && !out.rec.date) out.bad = 'Pick a date.';
          else if (!out.rec.item) out.bad = 'Fill in what this is for.';
          else if (kind === 'income' && !out.rec.party) out.bad = 'Fill in who paid.';
          else if (kind === 'bin' && !out.rec.year) out.bad = 'Fill in the year.';
        }
        if (out.bad) { error.textContent = out.bad; return; }
        store.saveRecord(Object.assign({ kind: kind }, editing ? { id: r.id } : {}, out.rec)).then(function () {
          close();
          ui.toast(noun.charAt(0).toUpperCase() + noun.slice(1) + ' saved.');
          if (another) open(kind, null, { date: out.rec.date, party: out.rec.party, type: out.rec.type, category: out.rec.category });
        }, function () { error.textContent = 'This could not be saved. Download a backup file from Settings now.'; });
      }
      form.addEventListener('submit', function (e) { e.preventDefault(); save(false); });

      add(form, [h('div', { class: 'actions wide' },
        editing ? h('button', { type: 'button', class: 'btn danger-quiet', onclick: function () {
          ui.confirm('Delete this ' + (kind === 'income' ? 'income entry' : noun) + '?', 'It is removed on every computer at the next backup.', 'Delete', true).then(function (ok) {
            if (ok) store.deleteRecord(r.id).then(function () { close(); ui.toast('Deleted.'); });
          });
        } }, 'Delete') : null,
        editing && kind !== 'bin' ? h('button', { type: 'button', class: 'btn', onclick: function () {
          var copy = Object.assign({}, r, { date: fmt.today() }); delete copy.id;
          close(); open(kind, null, copy);
        } }, 'Copy') : null,
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
        !editing && kind !== 'bin' ? h('button', { type: 'button', class: 'btn', onclick: function () { save(true); } }, 'Save and add another') : null,
        h('button', { type: 'submit', class: 'btn primary' }, 'Save'))]);
      body.appendChild(form);
      showPerUnit();
    });
  }

  FP.forms = { open: open };
})();
