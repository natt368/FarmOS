/* Small helpers for building the screens. Text is always set as text, never as HTML. */
(function () {
  'use strict';
  var FP = window.FP;

  function h(tag, attrs) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    add(el, Array.prototype.slice.call(arguments, 2));
    return el;
  }
  function add(el, kids) {
    kids.forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) add(el, c);
      else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    });
    return el;
  }

  var moneyFmt = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol' });
  var wholeFmt = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0 });
  var numFmt = new Intl.NumberFormat('en-CA', { maximumFractionDigits: 2 });
  var fmt = {
    money: function (n) { return n === null || n === undefined ? '' : moneyFmt.format(n); },
    whole: function (n) { return n === null || n === undefined ? '' : wholeFmt.format(n); },
    num: function (n) { return n === null || n === undefined ? '' : numFmt.format(n); },
    date: function (iso) {
      if (!iso) return 'No date';
      var p = iso.split('-');
      return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
    },
    when: function (iso) {
      if (!iso) return 'never';
      return new Date(iso).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    },
    size: function (n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; },
    today: function () {
      var d = new Date();
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
  };

  /* A modal window. Every window shows the backup badge in its title bar. */
  function dialog(title, build) {
    var el = h('dialog', { class: 'sheet' });
    var badge = FP.badge ? FP.badge() : null;
    function close() { if (el.open) el.close(); el.remove(); }
    var body = h('div', { class: 'sheet-body' });
    add(el, [
      h('div', { class: 'sheet-bar' }, h('h2', {}, title), badge,
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕')),
      body
    ]);
    el.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    document.body.appendChild(el);
    build(body, close);
    el.showModal();
    return { el: el, body: body, close: close };
  }

  function confirmBox(title, text, yes, danger) {
    return new Promise(function (resolve) {
      var done = false;
      var d = dialog(title, function (body, close) {
        add(body, [
          h('p', {}, text),
          h('div', { class: 'actions' },
            h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
            h('button', { type: 'button', class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: function () { done = true; resolve(true); close(); } }, yes))
        ]);
      });
      var seen = new MutationObserver(function () {
        if (!d.el.isConnected) { seen.disconnect(); if (!done) resolve(false); }
      });
      seen.observe(document.body, { childList: true });
    });
  }

  var toastBox = null;
  function toast(text, long) {
    if (!toastBox) toastBox = document.body.appendChild(h('div', { class: 'toasts', 'aria-live': 'polite' }));
    var t = toastBox.appendChild(h('div', { class: 'toast' }, text,
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Dismiss', onclick: function () { t.remove(); } }, '✕')));
    setTimeout(function () { t.remove(); }, long ? 12000 : 4000);
  }

  function saveFile(name, bytes, type) {
    var url = URL.createObjectURL(new Blob([bytes], { type: type }));
    var a = h('a', { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }

  FP.ui = { h: h, add: add, fmt: fmt, dialog: dialog, confirm: confirmBox, toast: toast, saveFile: saveFile };
})();
