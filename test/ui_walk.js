// Walk-around capture: plays the colour code on a fake WLED, then reads the synthetic walk video.
// Run: node test/ui_walk.js  (needs a static server on :8765; starts its own fake WLED on :8768)
const { chromium } = require('playwright'); const assert = require('assert'); const http = require('http'); const fs = require('fs');
const K = require('../js/coded.js'); const SHOT = __dirname + '/shots/';
fs.mkdirSync(SHOT, { recursive: true });

const got = [];
const state = { on: true, bri: 90, seg: [{ id: 0, start: 0, stop: 6, fx: 2, col: [[10, 20, 30]] }, { id: 1, start: 6, stop: 10, fx: 2 }] };
const wled = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Methods', '*'); res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') return res.end();
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/json/info') return res.end(JSON.stringify({ name: 'Fake', leds: { count: 10 } }));
  if (req.url === '/json/state' && req.method === 'GET') return res.end(JSON.stringify(state));
  let b = ''; req.on('data', d => b += d); req.on('end', () => { got.push(JSON.parse(b)); res.end('{"success":true}'); });
}).listen(8768);

(async () => {
  const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto('http://localhost:8765/capture3d.html?fresh');
  await page.fill('#fHost', 'localhost:8768'); await page.dispatchEvent('#fHost', 'change');
  await page.fill('#fCount', '10'); await page.dispatchEvent('#fCount', 'change');
  await page.fill('#fBri', '128'); await page.dispatchEvent('#fBri', 'change');

  // ---- play the pattern for a moment ----
  await page.click('text=Add walk-around');
  await page.fill('#viewForm input[type=number]', '120'); await page.dispatchEvent('#viewForm input[type=number]', 'change');
  await page.click('#viewForm >> text=Play pattern');
  await page.waitForTimeout(2000); await page.screenshot({ path: SHOT + 'walk_01_playing.png' });
  await page.click('#btnStopRun');
  await page.waitForFunction(() => LM.captureApp.api.curView().pattern);
  const pat = await page.evaluate(() => LM.captureApp.api.curView().pattern);
  assert.ok(pat.slots >= 10, 'played at least 10 colours, got ' + pat.slots);
  const code = K.makeCode(10);
  assert.deepStrictEqual(got[1].seg[0].i.slice(0, 4), [0, '808080', 1, '808080'], 'first slot is white at brightness 128');
  for (let s = 1; s < code.slots; s++) {
    const m = got[1 + s], want = K.slotClasses(code, s);
    const seen = [...m.seg[0].i.filter((x, k) => k % 2), ...m.seg[1].i.filter((x, k) => k % 2)];
    assert.deepStrictEqual(seen, [...want].map(c => ['800000', '008000', '000080'][c]), 'slot ' + s + ' colours');
    assert.deepStrictEqual(m.seg[1].i.filter((x, k) => !(k % 2)), [0, 1, 2, 3], 'segment 1 uses local indexes');
  }
  const last = got[got.length - 1];
  assert.strictEqual(last.bri, 90, 'WLED put back'); assert.strictEqual(last.seg[0].fx, 2);
  console.log(`pattern: ok, ${pat.slots} colours at ${pat.rate.toFixed(1)} a second`);

  // ---- read the walk-around video ----
  const fx = JSON.parse(fs.readFileSync(__dirname + '/fixtures/walk.json', 'utf8'));
  await page.fill('#fCount', String(fx.count)); await page.dispatchEvent('#fCount', 'change');
  await page.click('text=Add walk-around');
  await page.evaluate(() => { LM.captureApp.S.pickFor = LM.captureApp.api.curView().id; });
  const t0 = Date.now();
  await page.setInputFiles('#fileVideo', __dirname + '/fixtures/walk.mp4');
  await page.waitForTimeout(5000); await page.screenshot({ path: SHOT + 'walk_02_reading.png' });
  await page.waitForFunction(() => { const v = LM.captureApp.api.curView(); return v.walk && !LM.captureApp.S.busy; }, null, { timeout: 180000 });
  const v = await page.evaluate(() => LM.captureApp.api.curView());
  const proj = (f, id) => { const P = fx.P[f], X = fx.points[id]; const w = P[8] * X[0] + P[9] * X[1] + P[10] * X[2] + P[11]; return [(P[0] * X[0] + P[1] * X[1] + P[2] * X[2] + P[3]) / w, (P[4] * X[0] + P[5] * X[1] + P[6] * X[2] + P[7]) / w]; };
  let right = 0, wrong = 0;
  for (const [f, id, x, y] of v.walk.obs) { const [u, w] = proj(f, id); if (Math.hypot(x - u, y - w) < 2.5) right++; else wrong++; }
  const ids = new Set(v.walk.obs.map(o => o[1])).size;
  console.log(`walk: read in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${v.video.frames} frames, ${v.video.skipped} skipped, fps ${v.video.fps}; ${ids} IDs; ${right} right, ${wrong} wrong (${(wrong / (right + wrong) * 100).toFixed(2)}%)`);
  assert.ok(v.video.skipped <= 2, 'no frames skipped');
  assert.ok(ids >= 130, 'most LEDs identified');
  assert.ok(wrong / (right + wrong) < 0.005, 'under 0.5% wrong');
  assert.strictEqual(v.keys.length, 8);
  await page.waitForTimeout(500); await page.screenshot({ path: SHOT + 'walk_03_found.png' });
  await page.click('.keynav >> text=›'); await page.waitForTimeout(300); await page.screenshot({ path: SHOT + 'walk_04_next.png' });
  assert.strictEqual(errors.length, 0, errors.join('; '));
  console.log('ui_walk: all checks passed');
  await browser.close(); wled.close();
})().catch(e => { console.error('FAILED:', e.message); wled.close(); process.exit(1); });
