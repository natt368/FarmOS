// node tests/e2e.js
// Runs the app in Chromium against a stand-in Google Drive, with made-up data only.
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

/* ---- stand-in Google ---- */
const files = new Map();
let clock = Date.parse('2026-01-01T00:00:00Z'), nextId = 0;
const stamp = () => new Date(clock += 1000).toISOString();
function put(f) { const file = Object.assign({ id: 'id' + (++nextId), mimeType: 'application/gzip', appProperties: {}, parents: ['root'] }, f, { modifiedTime: stamp() }); files.set(file.id, file); return file; }
files.set('root', { id: 'root', name: 'My Drive', mimeType: 'application/vnd.google-apps.folder', parents: [] });
files.set('farm', { id: 'farm', name: 'Farm books', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] });
const meta = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, appProperties: f.appProperties, modifiedTime: f.modifiedTime, size: f.content ? String(f.content.length) : undefined, webViewLink: 'https://drive.google.com/file/' + f.id });
const backups = (kind) => [...files.values()].filter((f) => f.appProperties && f.appProperties.farmpro === kind);
const readBackup = (f) => JSON.parse(zlib.gunzipSync(f.content));

let beforeUpload = null;
async function drive(route) {
  const req = route.request(), url = new URL(req.url()), method = req.method();
  const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  if (req.headers().authorization !== 'Bearer tok') return json({ error: {} }, 401);
  const p = url.pathname;
  if (p === '/drive/v3/about') return json({ user: { emailAddress: 'owner@example.com' } });
  if (p === '/drive/v3/drives') return json({ drives: [] });
  if (p.startsWith('/upload/drive/v3/files')) {
    const boundary = '--' + /boundary=(\S+)/.exec(req.headers()['content-type'])[1];
    const body = req.postDataBuffer();
    const first = body.indexOf('\r\n\r\n') + 4, mid = body.indexOf('\r\n' + boundary, first);
    const info = JSON.parse(body.subarray(first, mid).toString());
    const start = body.indexOf('\r\n\r\n', mid + 2) + 4, end = body.lastIndexOf('\r\n' + boundary + '--');
    const content = Buffer.from(body.subarray(start, end));
    const id = p.split('/')[5];
    if (beforeUpload) { const hook = beforeUpload; await hook(info); }
    if (method === 'PATCH') {
      const f = files.get(id);
      Object.assign(f, { content, appProperties: info.appProperties, modifiedTime: stamp() });
      return json(meta(f));
    }
    return json(meta(put(Object.assign(info, { content }))));
  }
  const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(p);
  if (one) {
    const f = files.get(decodeURIComponent(one[1]));
    if (!f) return json({ error: {} }, 404);
    if (method === 'DELETE') { files.delete(f.id); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }); }
    if (url.searchParams.get('alt') === 'media') return route.fulfill({ status: 200, contentType: 'application/gzip', headers: { 'access-control-allow-origin': '*' }, body: f.content });
    return json(meta(f));
  }
  if (p === '/drive/v3/files' && method === 'POST') return json(meta(put(req.postDataJSON())));
  if (p === '/drive/v3/files') {
    const q = url.searchParams.get('q');
    const parent = /'([^']+)' in parents/.exec(q), tag = /appProperties has \{ key='(\w+)' and value='(\w+)' \}/.exec(q), mime = /mimeType='([^']+)'/.exec(q);
    let out = [...files.values()].filter((f) => f.id !== 'root' && (!/sharedWithMe = true/.test(q) || f.shared) &&
      (!parent || f.parents.includes(parent[1])) && (!tag || (f.appProperties || {})[tag[1]] === tag[2]) && (!mime || f.mimeType === mime[1]));
    if ((url.searchParams.get('orderBy') || '').startsWith('modifiedTime')) out.sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
    return json({ files: out.map(meta) });
  }
  json({ error: {} }, 400);
}

const GIS = `window.google = { accounts: { oauth2: {
  initTokenClient: (o) => ({ requestAccessToken: () => {
    const blocked = window.__needClick && !navigator.userActivation.isActive;
    setTimeout(() => blocked ? o.error_callback({ type: 'popup_failed_to_open' }) : o.callback({ access_token: 'tok', expires_in: 3600 }), 5);
  } }),
  revoke: (t, cb) => cb && cb() } } };`;

/* ---- computers ---- */
let browser, base;
const problems = [];
async function computer(name, opts = {}) {
  const context = await browser.newContext(Object.assign({ serviceWorkers: 'block' }, opts));
  await context.route('https://accounts.google.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: GIS }));
  await context.route('https://www.googleapis.com/**', drive);
  await context.addInitScript(() => {
    if (!localStorage.getItem('farmpro.drive')) localStorage.setItem('farmpro.drive', JSON.stringify({ clientId: 'test.apps.googleusercontent.com' }));
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(name + ': ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED/.test(m.text())) problems.push(name + ': ' + m.text()); });
  await page.goto(base);
  await page.waitForSelector('#main');
  return { page, context };
}
const connect = (c) => c.page.evaluate(async () => { await FP.drive.connect(); await FP.drive.setFolder({ id: 'farm', name: 'Farm books' }); });
const sync = (c) => c.page.evaluate(() => FP.drive.sync());
const up = (c) => c.page.evaluate(() => FP.drive.backupNow(false));
const items = (c) => c.page.evaluate(() => FP.list(FP.store.data, 'expense').map((r) => r.item).sort());
const addCost = (c, item, extra) => c.page.evaluate(([item, extra]) => FP.store.saveRecord(Object.assign({ kind: 'expense', date: '2026-04-01', item, party: 'Co-op', total: 100, category: 'Seed' }, extra)), [item, extra]);
const idOf = (c, item) => c.page.evaluate((item) => FP.list(FP.store.data, 'expense').find((r) => r.item === item).id, item);
const badge = (c) => c.page.locator('header .badge').textContent();
function step(text) { console.log('ok  ' + text); }

(async () => {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://localhost:' + server.address().port + '/';
  browser = await chromium.launch();

  const a = await computer('A'), b = await computer('B');
  await addCost(a, 'first');
  await connect(a); await connect(b);
  assert.deepStrictEqual(await items(b), ['first']);
  assert.strictEqual(backups('main').length, 1);
  step('a second computer loads what the first backed up');

  await a.context.setOffline(true); await b.context.setOffline(true);
  await addCost(a, 'x'); await addCost(b, 'y');
  assert.match(await badge(a), /Offline/);
  await a.context.setOffline(false);
  await a.page.waitForFunction(() => FP.drive.status.state === 'saved', null, { timeout: 15000 });
  await b.context.setOffline(false);
  await b.page.waitForFunction(() => FP.drive.status.state === 'saved', null, { timeout: 15000 });
  await sync(a);
  assert.deepStrictEqual(await items(a), ['first', 'x', 'y']);
  assert.deepStrictEqual(await items(b), ['first', 'x', 'y']);
  step('offline entries go up by themselves and both computers end with everything');

  const x = await idOf(a, 'x');
  await a.page.evaluate((id) => FP.store.saveRecord({ id, total: 111 }), x);
  await b.page.evaluate((id) => FP.store.saveRecord({ id, total: 222 }), x);
  await up(a); await up(b); await sync(a);
  assert.strictEqual(await a.page.evaluate((id) => FP.store.data.records[id].total, x), 222);
  step('the later edit of the same entry wins everywhere');

  await a.page.evaluate((id) => FP.store.deleteRecord(id), await idOf(a, 'y'));
  await up(a); await sync(b);
  assert.deepStrictEqual(await items(b), ['first', 'x']);
  step('a deletion stays deleted on the other computer');

  // both read, then A writes, then B overwrites A before A has looked again
  await addCost(a, 'same-a'); await addCost(b, 'same-b');
  await Promise.all([up(a), up(b)]);
  await sync(a); await sync(b); await sync(a);
  const all = ['first', 'same-a', 'same-b', 'x'];
  assert.deepStrictEqual(await items(a), all);
  assert.deepStrictEqual(await items(b), all);
  assert.deepStrictEqual(readBackup(backups('main')[0]).records.map((r) => r.item).sort(), all);
  step('two computers saving at the same moment both keep their entries');

  // the hard version: the other copy lands between this computer reading and writing
  await addCost(a, 'race-a'); await addCost(b, 'race-b');
  beforeUpload = async () => {
    beforeUpload = null;
    await up(b);
  };
  await up(a); await sync(b); await sync(a); await sync(b);
  const raced = [...all, 'race-a', 'race-b'].sort();
  assert.deepStrictEqual(await items(a), raced);
  assert.deepStrictEqual(await items(b), raced);
  step('a save that is overwritten mid-upload is recovered at the next sync');

  const empty = await computer('new');
  const before = backups('main')[0].modifiedTime;
  await empty.page.evaluate(() => { location.hash = '#settings'; });
  await empty.page.getByRole('button', { name: 'Load from Google Drive' }).click();
  await empty.page.waitForFunction((n) => FP.list(FP.store.data, 'expense').length === n, raced.length);
  assert.strictEqual(backups('main')[0].modifiedTime, before);
  step('a new computer finds the folder and loads without uploading over it');

  // restore an earlier daily copy through the screens
  const daily = backups('daily');
  assert.strictEqual(daily.length, 1, 'one daily copy per day');
  assert.deepStrictEqual(readBackup(daily[0]).records.map((r) => r.item), ['first']);
  await a.page.evaluate(() => { location.hash = '#settings'; });
  await a.page.getByRole('button', { name: 'Restore from Google Drive…' }).click();
  await a.page.getByRole('button', { name: /Daily copy/ }).click();
  await a.page.getByRole('button', { name: 'Replace records' }).click();
  await a.page.waitForFunction(() => FP.list(FP.store.data, 'expense').length === 1 && FP.drive.status.state === 'saved');
  await sync(b); await sync(empty);
  assert.deepStrictEqual(await items(b), ['first']);
  assert.deepStrictEqual(await items(empty), ['first']);
  step('a restored daily copy is taken by the other computers, old entries stay gone');

  await addCost(b, 'after-restore'); await up(b);
  await a.page.evaluate(() => { const c = JSON.parse(localStorage.getItem('farmpro.drive')); c.tokenExp = 0; localStorage.setItem('farmpro.drive', JSON.stringify(c)); });
  await a.context.addInitScript(() => { window.__needClick = true; });
  await a.page.evaluate(() => { location.hash = '#overview'; });
  await a.page.reload();
  await a.page.waitForFunction(() => window.FP && FP.drive.status.state === 'paused', null, { timeout: 20000 });
  assert.strictEqual(await a.page.locator('dialog, .banner').count(), 0, 'no error window on opening');
  await a.page.mouse.click(5, 300);
  await a.page.waitForFunction(() => FP.list(FP.store.data, 'expense').length === 2, null, { timeout: 15000 });
  step('an expired sign-in renews on the first click and loads the newest backup');

  // thousands of records
  const size = await a.page.evaluate(async () => {
    const d = FP.clone(FP.store.data);
    for (let i = 0; i < 5000; i++) d.records['bulk' + i] = { id: 'bulk' + i, kind: 'expense', date: '2026-04-01', item: 'Product ' + (i % 40), party: 'Co-op', qty: i, unit: 'bags', total: i * 3.5, category: 'Seed', updated: FP.nowISO(), src: 'manual' };
    const t = performance.now();
    await FP.store.addFromFile(d);
    await FP.drive.backupNow(false);
    return { ms: Math.round(performance.now() - t), state: FP.drive.status.state };
  });
  assert.strictEqual(size.state, 'saved');
  assert(backups('main')[0].content.length < 500000);
  step(`5,000 entries back up in ${size.ms} ms as ${Math.round(backups('main')[0].content.length / 1024)} KB`);

  // the screens themselves: upload a spreadsheet, add an expense, choose a folder, back up now
  const ui = await computer('ui', { acceptDownloads: true });
  const choose = async (page, button, file) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: button }).click()]);
    await chooser.setFiles(file);
  };
  // with nothing entered, the overview is still the overview; uploading lives in Settings
  await ui.page.locator('.summary').waitFor();
  assert.strictEqual(await ui.page.getByRole('button', { name: /Upload/ }).count(), 0);
  await ui.page.locator('main').getByRole('link', { name: 'Settings' }).click();
  assert(await ui.page.getByRole('button', { name: 'Download backup (JSON)' }).isDisabled());
  const book = path.join(__dirname, 'fixtures', 'made-up-2030.xls');
  await choose(ui.page, 'Upload Excel spreadsheet', book);
  const preview = ui.page.locator('dialog');
  await preview.getByRole('button', { name: 'Add to Farm Pro' }).waitFor();
  await preview.getByLabel(/Farm locations/).fill('North');
  await preview.getByLabel(/Farm locations/).blur();
  assert.match(await preview.innerText(), /2030 income\s+5\s+\$15,890\.25\s+Matches[\s\S]*2030 expenses\s+4\s+\$30,500\.50\s+Matches[\s\S]*10 new/);
  await preview.getByRole('button', { name: 'Add to Farm Pro' }).click();
  await ui.page.locator('.summary').waitFor();
  assert.match(await ui.page.locator('.summary').innerText(), /\$15,890[\s\S]*\$30,50[01]/);
  assert.strictEqual(await ui.page.evaluate(() => FP.list(FP.store.data, 'expense').find((r) => r.item === 'DK 75 canola').field), 'North');
  step('an Excel spreadsheet uploads through the screens and matches its own totals');

  await ui.page.locator('nav').getByRole('link', { name: 'Settings' }).click();
  await choose(ui.page, 'Upload Excel spreadsheet', book);
  await preview.getByText(/0 new, 10 already in Farm Pro/).waitFor();
  assert.strictEqual(await preview.getByLabel(/Farm locations/).inputValue(), 'North');
  assert(await preview.getByRole('button', { name: 'Add to Farm Pro' }).isDisabled());
  await preview.getByRole('button', { name: 'Cancel' }).click();
  step('the same spreadsheet a second time adds nothing');

  const [download] = await Promise.all([ui.page.waitForEvent('download'), ui.page.getByRole('button', { name: 'Download backup (JSON)' }).click()]);
  assert.match(download.suggestedFilename(), /^farm-pro-backup-\d{4}-\d\d-\d\d\.json$/);
  const saved = path.join(require('os').tmpdir(), download.suggestedFilename());
  await download.saveAs(saved);
  const copy = JSON.parse(fs.readFileSync(saved, 'utf8'));
  assert.deepStrictEqual([copy.app, copy.records.length], ['farmpro', 10]);
  const other = await computer('other');
  await other.page.evaluate(() => { location.hash = '#settings'; });
  await choose(other.page, 'Upload backup (JSON)', saved);
  await other.page.locator('.summary').waitFor();
  assert.strictEqual(await other.page.evaluate(() => Object.keys(FP.store.data.records).length), 10);
  fs.unlinkSync(saved);
  step('a JSON backup downloads, and uploading it on another computer brings everything back');

  await ui.page.evaluate(() => { location.hash = '#overview'; });
  await ui.page.getByRole('button', { name: 'Add expense' }).click();
  const form = ui.page.locator('dialog');
  await form.getByLabel('Product or service').fill('46-0-0 Urea');
  await form.getByLabel('Product or service').blur();
  assert.strictEqual(await form.getByLabel('Supplier').inputValue(), 'Co-op');
  assert.strictEqual(await form.getByLabel('Category').inputValue(), 'Fertilizer');
  await form.getByLabel('Total $').fill('abc');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  assert.match(await form.getByRole('alert').innerText(), /needs to be a number/);
  await form.getByLabel('Total $').fill('500');
  await form.getByLabel('Date').fill('2030-04-20');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await ui.page.waitForFunction(() => /\$31,00[01]/.test(document.querySelector('.summary').innerText));
  step('an expense can be added from the screens, filled in from the last purchase');

  files.clear();
  files.set('root', { id: 'root', name: 'My Drive', mimeType: 'application/vnd.google-apps.folder', parents: [] });
  files.set('farm', { id: 'farm', name: 'Farm books', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] });
  files.set('theirs', { id: 'theirs', name: 'Owner folder', mimeType: 'application/vnd.google-apps.folder', parents: ['elsewhere'], shared: true });
  await ui.page.evaluate(() => { location.hash = '#settings'; });
  await ui.page.getByRole('button', { name: 'Choose folder…' }).click();
  const picker = ui.page.locator('dialog');
  await picker.getByRole('button', { name: 'Owner folder shared with you' }).waitFor();
  await picker.getByRole('button', { name: 'Farm books', exact: true }).dblclick();
  await picker.getByRole('button', { name: 'Use this folder' }).click();
  await ui.page.waitForFunction(() => FP.drive.status.state === 'saved');
  await ui.page.getByRole('button', { name: 'Back up now' }).click();
  await ui.page.getByRole('heading', { name: 'Backed up' }).waitFor();
  assert.match(await ui.page.locator('dialog').innerText(), /My Drive \/ Farm books[\s\S]*owner@example\.com[\s\S]*Farm Pro backup - Test Farm\.json\.gz/);
  step('the folder browser and "Back up now" show where the backup went');

  // price history: what one chemical cost per unit in each year, narrowed by date
  await ui.page.keyboard.press('Escape');
  await ui.page.evaluate(() => Promise.all([['2029-04-02', 'Test Spray A', 2, 600], ['2029-06-01', 'Test Spray B', 5, 500], ['2030-04-03', 'test spray a', 4, 1400], ['2030-05-01', 'Chemical', 500, 1000]]
    .map(([date, item, qty, total]) => FP.store.saveRecord({ kind: 'expense', date, item, qty, total, unit: 'bag', party: 'Co-op', category: 'Chemical' }))));
  await ui.page.locator('nav').getByRole('link', { name: 'Expenses' }).click();
  await ui.page.getByRole('button', { name: 'Price history' }).click();
  assert.strictEqual(await ui.page.getByLabel('Type').inputValue(), 'Chemical');
  const prices = async () => (await ui.page.locator('table.prices').innerText()).replace(/\s+/g, ' ');
  assert.doesNotMatch(await prices(), /Chemical bag/); // a season's bill is not a product with a unit price
  assert.match(await prices(), /Total paid \$1,100 \$2,400/);
  await ui.page.getByLabel('Product').selectOption('test spray a');
  assert.match(await prices(), /2029 2030 Test Spray A bag \$300\.00 \$350\.00 Total paid \$600 \$1,400/);
  await ui.page.getByLabel('From date').fill('2030-01-01');
  assert.match(await prices(), /Per 2030 Test Spray A bag \$350\.00 Total paid \$1,400 Per acre farmed \$2\.80$/);
  await ui.page.getByLabel('To date').fill('2030-01-02');
  assert.match(await ui.page.locator('main').innerText(), /Nothing between those dates/);
  await ui.page.getByLabel('From date').fill('');
  await ui.page.getByLabel('To date').fill('');
  await ui.page.evaluate(() => Promise.all(['2030-06-01', '2030-07-01'].map((date) =>
    FP.store.saveRecord({ kind: 'expense', date, item: 'Test Spray C', qty: 500, total: 1000, unit: 'acres', party: 'Co-op', category: 'Chemical' }))));
  await ui.page.getByLabel('Product').selectOption('test spray c');
  assert.match(await prices(), /Test Spray C acres see below/); // two bills over the same land are not averaged
  step('price history shows what a chemical cost in each year, by type, product and date');

  // the overview leads with what is left; which year an expense counts in is chosen in Settings
  await ui.page.locator('nav').getByRole('link', { name: 'Overview' }).click();
  await ui.page.selectOption('#year', '2030');
  assert.match(await ui.page.locator('.summary').innerText(), /(Left over|Short) in 2030[\s\S]*Income\s+\$[\d,]+\s+Expenses\s+\$[\d,]+/);
  assert.strictEqual(await ui.page.locator('main #basis').count(), 0);
  await ui.page.getByRole('heading', { name: 'Month by month' }).waitFor();
  assert.match(await ui.page.locator('.page-head h1').innerText(), / 2030$/); // farm and year across the top
  await ui.page.evaluate(() => FP.store.saveRecord({ kind: 'expense', date: '2030-08-01', item: 'Test Spray D', qty: 1, unit: 'acres', party: 'Co-op', category: 'Chemical' }));
  assert.match(await ui.page.locator('#bell').getAttribute('aria-label'), /^\d+ entr(y needs|ies need) a look$/);
  await ui.page.locator('#bell').click();
  await ui.page.locator('dialog').getByRole('button', { name: /Test Spray D/ }).click();
  await ui.page.locator('dialog').waitFor(); // the entry opens for fixing
  await ui.page.keyboard.press('Escape');
  await ui.page.getByRole('heading', { name: 'Where it came from' }).waitFor();
  await ui.page.locator('.ranked').last().getByRole('button', { name: /Chemical/ }).click(); // a row opens its entries
  assert.strictEqual(await ui.page.locator('#f-category').inputValue(), 'Chemical');
  await ui.page.locator('nav').getByRole('link', { name: 'Settings' }).click();
  assert.strictEqual(await ui.page.getByLabel('Count each expense in the').inputValue(), 'paid');
  await ui.page.locator('nav').getByRole('link', { name: 'Yields' }).click();
  await ui.page.getByRole('button', { name: 'Add yield' }).waitFor();
  step('the new overview, the counting year in Settings, and yields in place of bins');

  // CSV export lives in Settings, under Yields; the year-end report prints from there or the overview
  assert.deepStrictEqual(await ui.page.locator('nav a').allInnerTexts(), ['Overview', 'Income', 'Expenses', 'Yields', 'Settings']);
  await ui.page.locator('nav').getByRole('link', { name: 'Expenses' }).click();
  assert.strictEqual(await ui.page.getByRole('button', { name: /Export/ }).count(), 0);
  await ui.page.locator('nav').getByRole('link', { name: 'Settings' }).click();
  const [sheet] = await Promise.all([ui.page.waitForEvent('download'), ui.page.getByRole('button', { name: 'Export expenses (CSV)' }).click()]);
  assert.strictEqual(sheet.suggestedFilename(), 'farm-pro-expenses-2030.csv');
  assert.match(require('fs').readFileSync(await sheet.path(), 'utf8'), /Date,Product,Supplier[\s\S]*Test Spray C/);
  await ui.page.evaluate(() => { window.printed = []; window.print = () => window.printed.push(document.getElementById('report').textContent); });
  await ui.page.getByRole('button', { name: 'Print report' }).click();
  await ui.page.locator('nav').getByRole('link', { name: 'Overview' }).click();
  await ui.page.locator('.page-head').getByRole('button', { name: 'Print report' }).click();
  const printed = await ui.page.evaluate(() => window.printed);
  assert.strictEqual(printed.length, 2);
  assert.match(printed[1], /2030 year-end report[\s\S]*Summary[\s\S]*Expenses by category[\s\S]*Chemical[\s\S]*Every expense entry[\s\S]*Test Spray C/);
  assert.strictEqual(await ui.page.locator('#report').count(), 1); // one at a time, never stacked up
  step('CSV files export from Settings, and the year-end report prints');

  // erasing needs a full minute's hold; the clock is faked so the test does not wait for it
  await ui.page.keyboard.press('Escape');
  await ui.page.evaluate(() => { location.hash = '#settings'; });
  await ui.page.clock.install();
  const erase = ui.page.locator('button.hold');
  const count = () => ui.page.evaluate(() => Object.keys(FP.store.data.records).length);
  const kept = await count();
  assert(kept > 0);
  const press = async () => { await erase.scrollIntoViewIfNeeded(); await erase.hover(); await ui.page.mouse.down(); };
  const nothingHappened = async () => {
    assert.strictEqual(await ui.page.locator('dialog').count(), 0);
    assert.strictEqual(await count(), kept);
    assert.match(await erase.innerText(), /^Hold 60 seconds to erase all records$/);
  };
  await erase.click();
  await nothingHappened();
  await press(); await ui.page.clock.runFor(59000);
  assert.match(await erase.innerText(), /Keep holding… [12] seconds/);
  await ui.page.mouse.up();
  await nothingHappened();
  await press(); await ui.page.clock.runFor(61000);
  await ui.page.mouse.move(2, 2); await ui.page.mouse.up(); // slid off: changed my mind
  await nothingHappened();
  await erase.focus(); await ui.page.keyboard.down('Space'); await ui.page.clock.runFor(5000); await ui.page.keyboard.up('Space');
  await nothingHappened();
  await press(); await ui.page.clock.runFor(30000);
  await ui.page.evaluate(() => FP.render()); // a screen refresh halfway does not start the minute over
  await ui.page.clock.runFor(30500);
  assert.match(await erase.innerText(), /Let go to continue/);
  await ui.page.mouse.up();
  await ui.page.getByRole('button', { name: 'Erase everything' }).click();
  await ui.page.waitForFunction(() => !Object.keys(FP.store.data.records).length);
  step('erasing everything takes a 60 second press and hold, then a yes');

  assert.deepStrictEqual(problems, []);
  step('no script errors on any computer');
  await browser.close(); server.close();
})().catch(async (e) => { console.error(e); console.error(problems); process.exit(1); });
