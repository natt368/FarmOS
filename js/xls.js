/*
 * Reads the cell values of an Excel workbook: .xls (Excel 97-2003) and .xlsx. Values only; a formula
 * gives the result Excel saved with it.
 *   FP.readWorkbook(bytes) -> Promise<{ sheets: [{ name, rows }] }>,  rows[row][column], both from 1.
 */
(function (root) {
  'use strict';
  var FP = root.FP = root.FP || {};

  var MAX_UNZIPPED = 80 * 1024 * 1024, MAX_COLUMN = 256;
  var ERRORS = { 0: '#NULL!', 7: '#DIV/0!', 15: '#VALUE!', 23: '#REF!', 29: '#NAME?', 36: '#NUM!', 42: '#N/A' };
  var DAMAGED = 'This spreadsheet is damaged and cannot be read.';
  var LOCKED = 'This spreadsheet is password protected. Remove the password in Excel, save it, and try again.';

  function view(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  function put(rows, row, col, value) {
    if (col > MAX_COLUMN || value === '' || value === null || value === undefined) return;
    (rows[row] || (rows[row] = []))[col] = value;
  }

  /* ---- .xls: a compound file holding a stream of BIFF8 records ---- */
  function isCompound(b) { return b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0; }

  function compoundStream(bytes, names) {
    var d = view(bytes), size = 1 << d.getUint16(30, true), miniSize = 1 << d.getUint16(32, true);
    var total = Math.ceil(bytes.length / size);
    function u32(o) { return d.getUint32(o, true); }
    function sector(n) {
      var at = (n + 1) * size;
      if (at >= bytes.length) throw new Error(DAMAGED);
      return bytes.subarray(at, at + size);
    }
    /* Which sectors hold the allocation table. */
    var tableSectors = [], i;
    for (i = 0; i < 109; i++) { if (u32(76 + i * 4) < 0xfffffffa) tableSectors.push(u32(76 + i * 4)); }
    for (var more = u32(68), seen = 0; more < 0xfffffffa && seen <= total; seen++) {
      var block = view(sector(more));
      for (i = 0; i < size / 4 - 1; i++) { var s = block.getUint32(i * 4, true); if (s < 0xfffffffa) tableSectors.push(s); }
      more = block.getUint32(size - 4, true);
    }
    var fat = [];
    tableSectors.forEach(function (n) {
      var v = view(sector(n));
      for (var k = 0; k + 4 <= v.byteLength; k += 4) fat.push(v.getUint32(k, true));
    });
    function join(parts, length) {
      var out = new Uint8Array(length), at = 0;
      for (var k = 0; k < parts.length && at < length; k++) {
        out.set(parts[k].subarray(0, Math.min(parts[k].length, length - at)), at);
        at += parts[k].length;
      }
      return out;
    }
    function chain(start, table, get) {
      var parts = [], n = start;
      while (n < 0xfffffffa) {
        parts.push(get(n));
        n = table[n];
        if (n === undefined || parts.length > table.length) throw new Error(DAMAGED);
      }
      return parts;
    }
    var dirParts = chain(u32(48), fat, sector), dir = join(dirParts, dirParts.length * size), dv = view(dir);
    var entries = [];
    for (i = 0; i + 128 <= dir.length; i += 128) {
      var len = dv.getUint16(i + 64, true), name = '';
      for (var c = 0; c < len / 2 - 1; c++) name += String.fromCharCode(dv.getUint16(i + c * 2, true));
      entries.push({ name: name, type: dir[i + 66], start: dv.getUint32(i + 116, true), size: dv.getUint32(i + 120, true) });
    }
    var entry = entries.filter(function (e) { return e.type === 2 && names.indexOf(e.name) >= 0; })[0];
    if (!entry) {
      if (entries.some(function (e) { return e.name === 'EncryptedPackage'; })) throw new Error(LOCKED);
      throw new Error('This file has no spreadsheet in it.');
    }
    if (entry.size > bytes.length) throw new Error(DAMAGED);
    if (entry.size >= u32(56)) return join(chain(entry.start, fat, sector), entry.size);

    /* Small streams live in 64-byte pieces inside the root entry's stream. */
    var miniFat = [];
    chain(u32(60), fat, sector).forEach(function (part) {
      var v = view(part);
      for (var k = 0; k + 4 <= v.byteLength; k += 4) miniFat.push(v.getUint32(k, true));
    });
    var rootParts = chain(entries[0].start, fat, sector), mini = join(rootParts, rootParts.length * size);
    return join(chain(entry.start, miniFat, function (n) { return mini.subarray(n * miniSize, (n + 1) * miniSize); }), entry.size);
  }

  /* Reads across a record and the CONTINUE records that follow it. */
  function Cursor(parts) { this.parts = parts; this.i = 0; this.at = 0; }
  Cursor.prototype.next = function () {
    while (this.i < this.parts.length && this.at >= this.parts[this.i].length) { this.i++; this.at = 0; }
    if (this.i >= this.parts.length) throw new Error(DAMAGED);
  };
  Cursor.prototype.u8 = function () { this.next(); return this.parts[this.i][this.at++]; };
  Cursor.prototype.u16 = function () { var a = this.u8(); return a | (this.u8() << 8); };
  Cursor.prototype.u32 = function () { var a = this.u16(); return (a | (this.u16() << 16)) >>> 0; };
  Cursor.prototype.skip = function (n) { while (n-- > 0) this.u8(); };
  Cursor.prototype.string = function () {
    var count = this.u16(), flags = this.u8();
    var runs = flags & 8 ? this.u16() : 0, extra = flags & 4 ? this.u32() : 0;
    var wide = flags & 1, out = '';
    for (var i = 0; i < count; i++) {
      /* Text cut by the end of a record starts again with a byte saying how wide it now is. */
      if (this.at >= this.parts[this.i].length) { this.next(); wide = this.u8() & 1; }
      out += String.fromCharCode(wide ? this.u16() : this.u8());
    }
    this.skip(runs * 4 + extra);
    return out;
  };

  function rkValue(rk) {
    var value;
    if (rk & 2) value = rk >> 2;
    else {
      var b = new DataView(new ArrayBuffer(8));
      b.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
      value = b.getFloat64(0, true);
    }
    return rk & 1 ? value / 100 : value;
  }

  function readXls(bytes) {
    var stream = compoundStream(bytes, ['Workbook', 'Book']), d = view(stream);
    function record(at) {
      if (at + 4 > stream.length) return null;
      var len = d.getUint16(at + 2, true);
      return { type: d.getUint16(at, true), body: stream.subarray(at + 4, at + 4 + len), next: at + 4 + len };
    }
    function joined(rec) {
      var parts = [rec.body], next = record(rec.next);
      while (next && next.type === 0x3c) { parts.push(next.body); next = record(next.next); }
      return new Cursor(parts);
    }

    var sheets = [], strings = [], rec = record(0);
    if (!rec || rec.type !== 0x809 || view(rec.body).getUint16(0, true) !== 0x600) {
      throw new Error('This spreadsheet is in a very old Excel format. Open it in Excel, save it as .xlsx, and try again.');
    }
    for (; rec && rec.type !== 0x0a; rec = record(rec.next)) {
      var v = view(rec.body);
      if (rec.type === 0x2f) throw new Error(LOCKED);
      if (rec.type === 0x85 && rec.body[5] === 0) { // a worksheet, not a chart
        var name = '', wide = rec.body[7] & 1;
        for (var i = 0; i < rec.body[6]; i++) name += String.fromCharCode(wide ? v.getUint16(8 + i * 2, true) : rec.body[8 + i]);
        sheets.push({ name: name, at: v.getUint32(0, true), rows: [] });
      }
      if (rec.type === 0xfc) {
        var cur = joined(rec);
        cur.u32();
        for (var n = cur.u32(); n > 0; n--) strings.push(cur.string());
      }
    }

    sheets.forEach(function (sheet) {
      var depth = 0, waiting = null;
      for (var r = record(sheet.at); r; r = record(r.next)) {
        if (r.type === 0x809) { depth++; continue; }
        if (r.type === 0x0a) { if (--depth <= 0) break; continue; }
        if (depth !== 1) continue; // charts inside the sheet
        var v = view(r.body), rows = sheet.rows;
        var row = r.body.length >= 4 ? v.getUint16(0, true) + 1 : 0, col = r.body.length >= 4 ? v.getUint16(2, true) + 1 : 0;
        if (r.type === 0xfd) put(rows, row, col, strings[v.getUint32(6, true)]);
        else if (r.type === 0x203) put(rows, row, col, v.getFloat64(6, true));
        else if (r.type === 0x27e) put(rows, row, col, rkValue(v.getInt32(6, true)));
        else if (r.type === 0xbd) {
          for (var k = 0; k < (r.body.length - 6) / 6; k++) put(rows, row, col + k, rkValue(v.getInt32(6 + k * 6, true)));
        } else if (r.type === 0x204 || r.type === 0xd6) {
          var c = joined(r); c.skip(6); put(rows, row, col, c.string());
        } else if (r.type === 0x205) {
          put(rows, row, col, r.body[7] ? ERRORS[r.body[6]] || '#VALUE!' : !!r.body[6]);
        } else if (r.type === 0x06) {
          if (v.getUint16(12, true) !== 0xffff) put(rows, row, col, v.getFloat64(6, true));
          else if (r.body[6] === 0) waiting = [row, col]; // the text follows in a STRING record
          else if (r.body[6] === 1) put(rows, row, col, !!r.body[8]);
          else if (r.body[6] === 2) put(rows, row, col, ERRORS[r.body[8]] || '#VALUE!');
        } else if (r.type === 0x207 && waiting) {
          put(rows, waiting[0], waiting[1], joined(r).string());
          waiting = null;
        }
      }
    });
    return { sheets: sheets.map(function (s) { return { name: s.name, rows: s.rows }; }) };
  }

  /* ---- .xlsx: a zip of XML files ---- */
  function unzip(bytes) {
    var d = view(bytes), end = -1;
    for (var i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65535; i--) {
      if (d.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error(DAMAGED);
    var entries = {}, at = d.getUint32(end + 16, true), decoder = new TextDecoder(), total = 0;
    for (var n = d.getUint16(end + 10, true); n > 0; n--) {
      if (d.getUint32(at, true) !== 0x02014b50) throw new Error(DAMAGED);
      var nameLength = d.getUint16(at + 28, true);
      entries[decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength))] = {
        method: d.getUint16(at + 10, true), packed: d.getUint32(at + 20, true),
        size: d.getUint32(at + 24, true), local: d.getUint32(at + 42, true)
      };
      at += 46 + nameLength + d.getUint16(at + 30, true) + d.getUint16(at + 32, true);
    }
    return function (name) {
      var e = entries[name];
      if (!e) return Promise.resolve(null);
      total += e.size;
      if (total > MAX_UNZIPPED) return Promise.reject(new Error('This spreadsheet is too large to read.'));
      var start = e.local + 30 + d.getUint16(e.local + 26, true) + d.getUint16(e.local + 28, true);
      var body = bytes.subarray(start, start + e.packed);
      if (e.method === 0) return Promise.resolve(decoder.decode(body));
      if (e.method !== 8) return Promise.reject(new Error(DAMAGED));
      if (!root.DecompressionStream) return Promise.reject(new Error('This browser is too old to open an .xlsx file. Update it and try again.'));
      var stream = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Response(stream).text().catch(function () { throw new Error(DAMAGED); });
    };
  }

  var NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
  function unescapeXml(s) {
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, function (all, e) {
      if (e[0] !== '#') return NAMED[e] || all;
      return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    }).replace(/_x([0-9a-fA-F]{4})_/g, function (all, hex) { return String.fromCharCode(parseInt(hex, 16)); });
  }
  /* Every <tag> in the text, with or without a namespace prefix: [attributes, inside]. */
  function tags(xml, tag) {
    var re = new RegExp('<(?:\\w+:)?' + tag + '(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?' + tag + '>)', 'g');
    var out = [], m;
    while ((m = re.exec(xml))) out.push([m[1], m[2] || '']);
    return out;
  }
  function attr(attrs, name) {
    var m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(attrs);
    return m ? unescapeXml(m[1]) : '';
  }
  function textOf(xml) {
    return tags(xml.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ''), 't').map(function (t) { return unescapeXml(t[1]); }).join('');
  }

  function sheetRows(xml, strings) {
    var rows = [], rowNumber = 0;
    tags(xml, 'row').forEach(function (row) {
      rowNumber = Number(attr(row[0], 'r')) || rowNumber + 1;
      var col = 0;
      tags(row[1], 'c').forEach(function (cell) {
        var ref = /^([A-Z]+)/.exec(attr(cell[0], 'r'));
        col = ref ? ref[1].split('').reduce(function (n, ch) { return n * 26 + ch.charCodeAt(0) - 64; }, 0) : col + 1;
        var type = attr(cell[0], 't'), v = tags(cell[1], 'v')[0], value = v ? unescapeXml(v[1]) : null;
        if (type === 'inlineStr') value = textOf(cell[1]);
        else if (value === null || value === '') return; // a formula saved without its result
        else if (type === 's') value = strings[Number(value)];
        else if (type === 'b') value = value === '1';
        else if (type !== 'str' && type !== 'e') value = Number(value);
        put(rows, rowNumber, col, value);
      });
    });
    return rows;
  }

  function readXlsx(bytes) {
    var file = unzip(bytes);
    return Promise.all([file('xl/workbook.xml'), file('xl/_rels/workbook.xml.rels'), file('xl/sharedStrings.xml')]).then(function (parts) {
      if (!parts[0] || !parts[1]) throw new Error('This file has no spreadsheet in it.');
      var targets = {};
      tags(parts[1], 'Relationship').forEach(function (r) { targets[attr(r[0], 'Id')] = attr(r[0], 'Target'); });
      var strings = parts[2] ? tags(parts[2], 'si').map(function (s) { return textOf(s[1]); }) : [];
      return Promise.all(tags(parts[0], 'sheet').map(function (s) {
        var target = targets[attr(s[0], 'r:id')] || '';
        var path = target.charAt(0) === '/' ? target.slice(1) : 'xl/' + target;
        return file(path).then(function (xml) { return { name: attr(s[0], 'name'), rows: xml ? sheetRows(xml, strings) : [] }; });
      })).then(function (sheets) { return { sheets: sheets }; });
    });
  }

  function looksLikeExcel(bytes) { return isCompound(bytes) || (bytes[0] === 0x50 && bytes[1] === 0x4b); }

  FP.looksLikeExcel = looksLikeExcel;
  FP.readWorkbook = function (bytes) {
    return Promise.resolve().then(function () {
      if (!looksLikeExcel(bytes)) throw new Error('This is not an Excel file. Pick an .xls or .xlsx file.');
      return isCompound(bytes) ? readXls(bytes) : readXlsx(bytes);
    }).catch(function (e) {
      /* A damaged file can fail anywhere; say so in plain words. */
      throw e instanceof RangeError || e instanceof TypeError ? new Error(DAMAGED) : e;
    });
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = FP;
})(typeof window !== 'undefined' ? window : globalThis);
