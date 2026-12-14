// Run: node test/capture.test.js
const assert = require('assert'); const C = require('../js/capture.js');

// ---- schedule and messages ----
{
  const s = C.schedule({ count: 3, period: 300 });
  assert.deepStrictEqual(s.events.map(e => e.k + (e.i != null ? e.i : '')), ['dark', 'flash', 'dark', 'led0', 'led1', 'led2', 'dark', 'flash', 'dark']);
  assert.strictEqual(s.total, 1500 + 1000 + 1000 + 900 + 1000 + 1000 + 500);
}
{
  const state = { seg: [{ id: 0, start: 0, stop: 100 }, { id: 1, start: 100, stop: 200 }, { id: 2, start: 0, stop: 0 }] };
  const { segs, warnings } = C.readSegments(state, 200);
  assert.strictEqual(segs.length, 2); assert.strictEqual(warnings.length, 0);
  assert.deepStrictEqual(C.segFor(segs, 150), { id: 1, local: 50 });
  // stepping across the boundary between the two runs touches both segments in one message
  assert.deepStrictEqual(C.msgStep(segs, 99, 100, [255, 255, 255]), { transition: 0, seg: [{ id: 0, frz: true, i: [99, '000000'] }, { id: 1, frz: true, i: [0, 'FFFFFF'] }] });
  assert.deepStrictEqual(C.msgStep(segs, 10, 11, [255, 128, 0]).seg, [{ id: 0, frz: true, i: [10, '000000', 11, 'FF8000'] }]);
  const all = C.msgAll(segs, [255, 255, 255], 40);
  assert.strictEqual(all.bri, 40); assert.strictEqual(all.seg.length, 2); assert.strictEqual(all.seg[1].frz, false);
  const bad = C.readSegments({ seg: [{ id: 0, start: 0, stop: 150, rev: true, grp: 2 }] }, 200).warnings;
  assert.strictEqual(bad.length, 3, bad.join(' | '));
}

// ---- a synthetic view: LEDs on a dark frame, decoded end to end ----
const W = 160, H = 120, FPS = 30;
let seed = 11; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const N = 12, truth = [];
for (let i = 0; i < N; i++) truth.push([20 + (i % 6) * 22 + rnd() * 3, 30 + Math.floor(i / 6) * 50 + rnd() * 3]);
const hidden = new Set([5]);             // behind a branch: never seen
const reflect = { 8: [140, 110] };       // a dim second image of LED 8 on the floor
const sch = C.schedule({ count: N, period: 300 });
// The log: each event acknowledged 20 to 60 ms after its nominal time. The video starts 0.7 s before the run.
const log = sch.events.map(e => Object.assign({}, e, { t: e.t + 20 + rnd() * 40 }));
const VIDEO_OFFSET = 0.7;
function stateAt(t) { // t in video seconds; what WLED shows
  const ms = (t - VIDEO_OFFSET) * 1000; let cur = log[0];
  for (const e of log) if (e.t <= ms) cur = e;
  return ms < 0 ? { k: 'dark' } : cur;
}
function frame(t) {
  const rgba = new Uint8Array(W * H * 4), st = stateAt(t), amb = 8 + 6 * (t / 30);   // room slowly brightens
  const lit = st.k === 'flash' ? truth.map((p, i) => i) : st.k === 'led' ? [st.i] : [];
  const V = new Float32Array(W * H).fill(amb);
  const blob = (x, y, a, s) => { for (let yy = Math.max(0, (y - 8) | 0); yy < Math.min(H, y + 8); yy++) for (let xx = Math.max(0, (x - 8) | 0); xx < Math.min(W, x + 8); xx++) V[yy * W + xx] += a * Math.exp(-((xx - x) ** 2 + (yy - y) ** 2) / (2 * s * s)); };
  for (const i of lit) {
    if (hidden.has(i)) continue;
    blob(truth[i][0], truth[i][1], 200, 1.6);
    if (reflect[i]) blob(reflect[i][0], reflect[i][1], 60, 2.5);
  }
  if (st.k === 'flash') for (let p = 0; p < V.length; p++) V[p] += 25;             // the room lights up in a flash
  for (let p = 0, j = 0; p < V.length; p++, j += 4) { const v = Math.max(0, Math.min(255, V[p] + (rnd() - 0.5) * 6)); rgba[j] = v; rgba[j + 1] = v * 0.8; rgba[j + 2] = v * 0.6; rgba[j + 3] = 255; }
  return rgba;
}
const dur = VIDEO_OFFSET + sch.total / 1000 + 0.5, times = [], trace = [];
for (let t = 0; t < dur; t += 1 / FPS) { times.push(t); trace.push(C.meanV(frame(t))); }
const fl = C.findFlashes(times, trace);
assert.ok(fl && fl.start && fl.end, 'both flashes found'); assert.strictEqual(fl.count, 2);
const trueRise = VIDEO_OFFSET + log.find(e => e.k === 'flash').t / 1000;
assert.ok(Math.abs(fl.start.rise - trueRise) < 1 / FPS, `start flash at ${fl.start.rise.toFixed(3)}, truth ${trueRise.toFixed(3)}`);
const map = C.timeMap(log, fl);
assert.ok(Math.abs(map.drift) < 50, 'no drift ' + map.drift);
const wins = C.stepWindows(log, map);
assert.strictEqual(wins.length, N);
// the windows must sit inside the true steps
for (const w of wins) { const e = log.findIndex(x => x.k === 'led' && x.i === w.i); const a = VIDEO_OFFSET + log[e].t / 1000, b = VIDEO_OFFSET + log[e + 1].t / 1000; assert.ok(w.a > a && w.b < b, `window for ${w.i} inside its step`); }
// dark frame, then decode
const dw = C.darkWindow(log, map), dark = new Float32Array(W * H); let dn = 0;
for (const t of times) if (t >= dw.a && t <= dw.b) { C.addFrame(dark, frame(t)); dn++; }
for (let p = 0; p < dark.length; p++) dark[p] /= dn;
const dec = C.makeDecoder(W, H, wins, dark);
for (const t of times) if (dec.wants(t)) dec.add(t, frame(t));
const res = dec.finish();
assert.strictEqual(res.length, N);
for (const r of res) {
  if (hidden.has(r.i)) { assert.ok(!r.ok, `LED ${r.i} is hidden, so missing (conf ${r.conf.toFixed(2)})`); continue; }
  assert.ok(r.ok, `LED ${r.i} found (conf ${r.conf.toFixed(2)})`);
  const e = Math.hypot(r.x - truth[r.i][0], r.y - truth[r.i][1]);
  assert.ok(e < 0.35, `LED ${r.i} within 0.35 px, off by ${e.toFixed(2)}`);
}
assert.ok(res[8].ratio > 0.1 && res[8].ok, 'reflection seen as a weaker second blob, LED still found');

// a log that does not match the video (wrong period) is caught by the end flash
{
  const wrong = C.schedule({ count: N, period: 330 }).events;
  const m2 = C.timeMap(wrong, fl);
  assert.ok(Math.abs(m2.drift) > 200, 'drift reported for a mismatched log');
}
if (process.env.V) for (const r of res) console.log(r.i, r.ok, (r.conf||0).toFixed(2), (r.ratio||0).toFixed(2), r.frames, r.x && Math.hypot(r.x - truth[r.i][0], r.y - truth[r.i][1]).toFixed(3));
console.log("capture: all checks passed");
