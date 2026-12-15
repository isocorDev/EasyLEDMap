// 3D capture page: runs the sequencer against a fake WLED, then decodes the fixture video.
// Run: node test/ui_capture.js  (needs a static server on :8765; starts its own fake WLED on :8766)
const { chromium } = require('playwright'); const assert = require('assert'); const http = require('http'); const fs = require('fs');
const FIX = __dirname + '/fixtures/capture_view', SHOT = __dirname + '/shots/';
fs.mkdirSync(SHOT, { recursive: true });

// A fake WLED: two segments of 3 and 2 LEDs, JSON API with CORS like the real one.
const got = [];
let state = { on: true, bri: 128, ps: 3, seg: [{ id: 0, start: 0, stop: 3, fx: 9, col: [[255, 0, 0]] }, { id: 1, start: 3, stop: 5, fx: 9, col: [[0, 0, 255]] }] };
const wled = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Methods', '*'); res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') { res.end(); return; }
  if (req.url === '/json/info') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ name: 'Fake tree', ver: '0.15.4', leds: { count: 5 } })); return; }
  if (req.url === '/json/state' && req.method === 'GET') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(state)); return; }
  if (req.url === '/json/state' && req.method === 'POST') { let b = ''; req.on('data', d => b += d); req.on('end', () => { got.push({ t: Date.now(), m: JSON.parse(b) }); res.setHeader('Content-Type', 'application/json'); res.end('{"success":true}'); }); return; }
  res.statusCode = 404; res.end();
}).listen(8766);

(async () => {
  const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto('http://localhost:8765/capture3d.html?fresh');
  await page.screenshot({ path: SHOT + 'cap_01_empty.png' });

  // ---- sequencer ----
  await page.fill('#fHost', 'localhost:8766'); await page.dispatchEvent('#fHost', 'change');
  await page.fill('#fCount', '5'); await page.dispatchEvent('#fCount', 'change');
  await page.fill('#fPeriod', '150'); await page.dispatchEvent('#fPeriod', 'change');
  await page.click('#btnConnect'); await page.waitForFunction(() => /Connected/.test(document.getElementById('connState').textContent));
  assert.match(await page.textContent('#connState'), /Fake tree 0\.15\.4, 5 LEDs/);
  await page.click('#viewForm >> text=Run capture');
  await page.waitForTimeout(2500); await page.screenshot({ path: SHOT + 'cap_02_countdown.png' });
  await page.waitForFunction(() => { const v = LM.captureApp.api.curView(); return v && v.log; }, null, { timeout: 30000 });
  const log = await page.evaluate(() => LM.captureApp.api.curView().log);
  assert.deepStrictEqual(log.events.map(e => e.k + (e.i != null ? e.i : '')), ['dark', 'flash', 'dark', 'led0', 'led1', 'led2', 'led3', 'led4', 'dark', 'flash', 'dark']);
  for (let k = 1; k < log.events.length; k++) assert.ok(log.events[k].t > log.events[k - 1].t, 'log times increase');
  const ms = got.map(g => g.m);
  assert.strictEqual(ms.length, 12, 'one message per event plus the restore');
  assert.deepStrictEqual(ms[1].seg.map(s => s.col[0]), [[255, 255, 255], [255, 255, 255]], 'flash lights both segments');
  assert.deepStrictEqual(ms[5].seg, [{ id: 0, frz: true, i: [1, '000000', 2, 'FFFFFF'] }], 'step 2 in segment 0');
  assert.deepStrictEqual(ms[6].seg, [{ id: 0, frz: true, i: [2, '000000'] }, { id: 1, frz: true, i: [0, 'FFFFFF'] }], 'step 3 crosses into segment 1');
  const restore = ms[ms.length - 1];
  assert.strictEqual(restore.bri, 128); assert.strictEqual(restore.ps, undefined, 'restore does not reload a preset'); assert.strictEqual(restore.seg[0].fx, 9);
  console.log('sequencer: ok,', log.events.length, 'events, transport', log.transport);

  // ---- decode the fixture video in a second view ----
  const fx = JSON.parse(fs.readFileSync(FIX + '.json', 'utf8'));
  await page.click('text=Add tripod view');
  await page.evaluate(fx => { const v = LM.captureApp.api.curView(); v.log = { events: fx.log, opts: fx.opts, at: new Date().toISOString(), transport: 'http', warnings: [], late: 0 }; }, fx);
  await page.evaluate(() => { LM.captureApp.S.pickFor = LM.captureApp.api.curView().id; });
  await page.setInputFiles('#fileVideo', FIX + '.mp4');
  await page.waitForTimeout(6000); await page.screenshot({ path: SHOT + 'cap_03_reading.png' });
  await page.waitForFunction(() => { const v = LM.captureApp.api.curView(); return v && v.dets && !LM.captureApp.S.busy; }, null, { timeout: 120000 });
  const v = await page.evaluate(() => LM.captureApp.api.curView());
  assert.deepStrictEqual(v.work, { w: fx.w, h: fx.h });
  let worst = 0, sum = 0, n = 0;
  for (const d of v.dets) {
    const ok = !d.noFrames && d.conf >= 0.3;
    if (fx.hidden.includes(d.i)) { assert.ok(!ok, `LED ${d.i} is hidden but was found (conf ${d.conf})`); continue; }
    assert.ok(ok, `LED ${d.i} should be found (conf ${d.conf}, frames ${d.frames})`);
    const e = Math.hypot(d.x - fx.truth[d.i][0], d.y - fx.truth[d.i][1]); worst = Math.max(worst, e); sum += e; n++;
  }
  console.log(`decode: ${n} found, ${fx.hidden.length} hidden, mean error ${(sum / n).toFixed(3)} px, worst ${worst.toFixed(3)} px, drift ${v.drift} ms, start flash refined ${v.flashes.refined}`);
  assert.ok(worst < 0.6, 'every LED within 0.6 px');
  for (const i of fx.reflect) assert.ok(v.dets[i].ratio > 0.05, `reflection of ${i} noticed as a second blob`);
  assert.ok(Math.abs(v.drift) < 40, 'no drift');
  assert.ok(v.bg && v.bg.startsWith('data:image/jpeg'), 'background picture kept');
  await page.waitForTimeout(400); await page.screenshot({ path: SHOT + 'cap_04_found.png' });

  // ---- hand edit: click an LED to drop it ----
  const i0 = v.dets.find(d => !fx.hidden.includes(d.i)).i;
  const p = await page.evaluate(i => { const d = LM.captureApp.api.curView().dets[i]; return LM.captureApp.api.toScreen(d.x, d.y); }, i0);
  const box = await page.locator('#canvas').boundingBox();
  await page.mouse.click(box.x + p[0], box.y + p[1]);
  assert.strictEqual(await page.evaluate(i => LM.captureApp.api.curView().over[i], i0), false, 'click drops the LED');
  assert.strictEqual(await page.evaluate(() => LM.captureApp.api.viewStats(LM.captureApp.api.curView()).found), n - 1);

  // ---- survives a reload ----
  await page.waitForTimeout(500);
  await page.goto('http://localhost:8765/capture3d.html');
  const views = await page.evaluate(() => LM.captureApp.S.project.sessions[0].views.map(v => [!!v.log, v.dets ? v.dets.length : 0]));
  assert.deepStrictEqual(views, [[true, 0], [true, fx.opts.count]]);
  // mobile width renders without errors
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300); await page.screenshot({ path: SHOT + 'cap_05_phone.png', fullPage: true });

  assert.strictEqual(errors.length, 0, errors.join('; '));
  console.log('ui_capture: all checks passed');
  await browser.close(); wled.close();
})().catch(e => { console.error('FAILED:', e.message); wled.close(); process.exit(1); });
