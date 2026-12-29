// node --test tests/core.test.js   (made-up data only: the repository is public)
const test = require('node:test');
const assert = require('node:assert');
const FP = require('../js/core.js');

const T = (n) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const cost = (id, updated, extra) => Object.assign({ id, kind: 'expense', date: '2026-04-01', item: id, party: 'Supplier', qty: 10, unit: 'bags', total: 100, category: 'Seed', updated, src: 'manual' }, extra);
const sale = (id, updated, extra) => Object.assign({ id, kind: 'income', type: 'grain', date: '2026-05-01', item: 'Wheat', party: 'Buyer', qty: 100, unit: 'bu', total: 900, updated, src: 'manual' }, extra);
const data = (records, extra) => Object.assign(FP.emptyData(), { records: Object.fromEntries(records.map((r) => [r.id, r])), savedAt: T(1) }, extra);
const ids = (d) => Object.keys(d.records).sort();

test('both sides keep what the other added', () => {
  const r = FP.merge(data([cost('x', T(1))]), data([cost('y', T(2))], { savedAt: T(2) }));
  assert.deepStrictEqual(ids(r.data), ['x', 'y']);
  assert.strictEqual(r.fromRemote, 1);
});

test('the later edit wins, whichever side it is on', () => {
  const a = data([cost('x', T(5), { total: 1 })]), b = data([cost('x', T(9), { total: 2 })]);
  assert.strictEqual(FP.merge(a, b).data.records.x.total, 2);
  assert.strictEqual(FP.merge(b, a).data.records.x.total, 2);
});

test('a deletion is not undone by the other copy, but a later edit survives it', () => {
  const deleted = data([], { tombs: { x: T(5) } });
  assert.deepStrictEqual(ids(FP.merge(deleted, data([cost('x', T(2))])).data), []);
  assert.deepStrictEqual(ids(FP.merge(deleted, data([cost('x', T(7))])).data), ['x']);
});

test('a restore wins outright; only entries typed after it are added', () => {
  const restored = data([cost('old', T(1))], { replacedAt: T(10), savedAt: T(10) });
  const other = data([cost('before', T(8)), cost('after', T(12))], { savedAt: T(12) });
  for (const [a, b] of [[other, restored], [restored, other]]) {
    assert.deepStrictEqual(ids(FP.merge(a, b).data), ['after', 'old']);
    assert.strictEqual(FP.merge(a, b).data.replacedAt, T(10));
  }
});

test('each setting keeps its own newest value', () => {
  const a = data([], { settings: { 'acres:2026': { v: 500, u: T(5) }, farmName: { v: 'Old', u: T(1) } } });
  const b = data([], { settings: { farmName: { v: 'New', u: T(3) } }, savedAt: T(20) });
  const s = FP.merge(a, b).data.settings;
  assert.strictEqual(s['acres:2026'].v, 500);
  assert.strictEqual(s.farmName.v, 'New');
});

test('logs are joined, never replaced', () => {
  const now = new Date().toISOString();
  const a = data([], { log: [{ t: now, text: 'a' }], replacedAt: T(10) });
  const b = data([], { log: [{ t: now, text: 'b' }, { t: now, text: 'a' }] });
  assert.deepStrictEqual(FP.merge(a, b).data.log.map((e) => e.text).sort(), ['a', 'b']);
});

test('loading the same file twice adds nothing and keeps hand edits and deletions', () => {
  const file = data([cost('imp-1', T(1), { src: 'import' }), cost('imp-2', T(1), { src: 'import' })]);
  const mine = data([cost('typed', T(3))], { tombs: {} });
  assert.strictEqual(FP.addRecords(mine, file).added, 2);
  mine.records['imp-1'] = cost('imp-1', T(9), { total: 5 });
  delete mine.records['imp-2'];
  mine.tombs['imp-2'] = T(9);
  const again = FP.addRecords(mine, file);
  assert.deepStrictEqual([again.added, again.updated], [0, 0]);
  assert.strictEqual(mine.records['imp-1'].total, 5);
  assert.deepStrictEqual(ids(mine), ['imp-1', 'typed']);
});

test('report: balance, bushels from grain only, per category and month', () => {
  const s = FP.summary(data([
    cost('seed', T(1), { total: 100 }),
    cost('fert', T(1), { total: 250, category: 'Fertilizer', date: '2025-11-02', cropYear: 2026 }),
    sale('wheat', T(1)),
    sale('rebate', T(1), { type: 'rebate', qty: 5000, unit: '', total: 5000, item: 'Seed rebate' }),
    sale('straw', T(1), { type: 'straw', qty: 30, unit: 'bales', total: 300 }),
    cost('gap', T(1), { total: null })
  ], { settings: { 'acres:2026': { v: 10, u: T(1) } } }), 2026, 'paid');
  assert.strictEqual(s.income, 6200);
  assert.strictEqual(s.expense, 100);
  assert.strictEqual(s.bushels, 100);
  assert.strictEqual(s.avgPrice, 9);
  assert.strictEqual(s.acres, 10);
  assert.strictEqual(s.months[4].income, 6200);
  assert.strictEqual(s.needsLook.length, 1);
});

test('report by crop year counts a fall purchase with the next crop', () => {
  const d = data([cost('fert', T(1), { total: 250, category: 'Fertilizer', date: '2025-11-02', cropYear: 2026 })]);
  assert.strictEqual(FP.summary(d, 2026, 'crop').expense, 250);
  assert.strictEqual(FP.summary(d, 2026, 'crop').months[0].expense, 250);
  assert.strictEqual(FP.summary(d, 2025, 'crop').expense, 0);
  assert.strictEqual(FP.summary(d, 2025, 'paid').expense, 250);
});

test('files that are not backups are refused and records are cleaned', () => {
  assert.throws(() => FP.fromBackup({ app: 'other', records: [] }), /not a Farm Pro backup/);
  const d = FP.fromBackup({ app: 'farmpro', version: 1, records: [{ id: 'a', kind: 'expense', total: '1,200.50', date: 'soon', evil: 1 }, { kind: 'expense' }] });
  assert.deepStrictEqual(ids(d), ['a']);
  assert.strictEqual(d.records.a.total, 1200.5);
  assert.strictEqual(d.records.a.date, '');
  assert.strictEqual(d.records.a.evil, undefined);
});

/* ---- Excel workbooks (made-up ones in tests/fixtures) ---- */
const fs = require('fs'), path = require('path');
require('../js/xls.js');
require('../js/import.js');
const fixture = (kind) => FP.readWorkbook(new Uint8Array(fs.readFileSync(path.join(__dirname, 'fixtures', 'made-up-2030.' + kind))))
  .then((book) => Object.assign({ name: 'made-up-2030.' + kind }, book));
const rows = (d, kind) => FP.list(d, kind).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
const content = (d) => Object.values(d.records).map((r) => Object.assign({}, r, { updated: '' })).sort((a, b) => a.id.localeCompare(b.id));

test('an .xls workbook becomes records that add up to its REPORT page', async () => {
  const res = await FP.importWorkbooks([await fixture('xls')], ['north']);
  assert.deepStrictEqual(res.years, [{ year: 2030, costs: 4, sales: 5, income: 15890.25, expense: 30500.5, sheetIncome: 15890.25, sheetCosts: 30500.5 }]);
  const [canola, urea, durum, bin] = rows(res.data, 'expense');
  assert.deepStrictEqual([canola.date, canola.category, canola.crop, canola.cropYear, canola.field, canola.total], ['2030-03-03', 'Seed', 'Canola', 2031, 'North', 20000]);
  assert.strictEqual(urea.category, 'Fertilizer');
  assert.deepStrictEqual([durum.qty, durum.unit], [200, 'bushels']); // typed the other way round in the sheet
  assert.deepStrictEqual([bin.category, bin.total], ['Equipment & storage', null]);
  const [rebate, screening, wheat, straw, custom] = rows(res.data, 'income');
  assert.deepStrictEqual([rebate.type, screening.type, screening.item], ['rebate', 'screening', 'Barley screenings']);
  assert.deepStrictEqual([wheat.item, wheat.qty, wheat.price, wheat.protein, wheat.dockage], ['Wheat', 1000, 9, 13.5, 2]);
  assert.deepStrictEqual([straw.type, straw.unit, custom.type, custom.unit, custom.qty], ['straw', 'bales', 'custom', 'acres', 120]);
  assert.strictEqual(rows(res.data, 'bin')[0].item, 'Dk 75-65');
  assert.strictEqual(res.data.settings['acres:2030'].v, 500);
  assert.match(res.warnings.join('\n'), /month number column says 5[\s\S]*no dollar amount/);
});

test('the same workbook as .xlsx gives the same records, and uploading it again adds nothing', async () => {
  const a = await FP.importWorkbooks([await fixture('xls')]), b = await FP.importWorkbooks([await fixture('xlsx')]);
  assert.deepStrictEqual(content(b.data), content(a.data));
  const mine = FP.emptyData();
  assert.strictEqual(FP.addRecords(mine, a.data).added, 10);
  assert.deepStrictEqual(FP.addRecords(mine, b.data), { added: 0, updated: 0, kept: 10 });
});

test('files that cannot be imported say why', async () => {
  await assert.rejects(FP.readWorkbook(new TextEncoder().encode('date,amount')), /not an Excel file/);
  const xls = new Uint8Array(fs.readFileSync(path.join(__dirname, 'fixtures', 'made-up-2030.xls')));
  await assert.rejects(FP.readWorkbook(xls.slice(0, 1024)), /damaged|no spreadsheet/);
  await assert.rejects(FP.importWorkbooks([{ name: 'other.xls', sheets: [{ name: 'Sheet1', rows: [] }] }]), /INFORMATION\.SHEET/);
  const book = await fixture('xls');
  await assert.rejects(FP.importWorkbooks([book, book]), /both for 2030/);
});
