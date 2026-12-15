// Run: node test/coded.test.js   (needs ffmpeg to read test/fixtures/walk.mp4)
const assert = require('assert'); const K = require('../js/coded.js'); const fs = require('fs'); const { spawn } = require('child_process');
(async () => {

// ---- the code ----
const code = K.makeCode(200);
assert.strictEqual(code.D, 5); assert.strictEqual(code.slots, 7);
for (let i = 0; i < 200; i++) assert.strictEqual(K.decode(code, K.encode(code, i)), i);
for (let i = 0; i < 200; i++) { const d = K.encode(code, i); for (let k = 0; k < d.length; k++) for (const v of [0, 1, 2]) if (v !== d[k]) { const e = d.slice(); e[k] = v; assert.strictEqual(K.decode(code, e), -1, 'every single wrong digit is caught'); } }
assert.strictEqual(K.makeCode(1000).D, 7);
// neighbours get different codes in most digits
{ let same = 0; for (let i = 1; i < 200; i++) { const a = K.encode(code, i), b = K.encode(code, i - 1); same += a.filter((x, k) => x === b[k]).length; } assert.ok(same / 199 < 2.5, 'neighbour codes share few digits'); }
const s3 = K.slotClasses(code, 3); assert.strictEqual(s3[7], K.encode(code, 7)[2]); assert.ok(K.slotClasses(code, 0).every(c => c === K.W));

// ---- decode the synthetic walk-around ----
const fx = JSON.parse(fs.readFileSync(__dirname + '/fixtures/walk.json', 'utf8'));
const W = fx.w, H = fx.h, FS = W * H * 4;
const tr = K.makeTracker({ gate: 8 });
let blobsTotal = 0, nF = 0;
await new Promise((res, rej) => {
  const p = spawn('ffmpeg', ['-loglevel', 'error', '-i', __dirname + '/fixtures/walk.mp4', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
  let buf = Buffer.alloc(FS), fill = 0;
  p.stdout.on('data', d => { let o = 0; while (o < d.length) { const n = Math.min(FS - fill, d.length - o); d.copy(buf, fill, o, o + n); fill += n; o += n; if (fill === FS) { const b = K.detectBlobs(buf, W, H); blobsTotal += b.length; tr.step(nF++, b); fill = 0; } } });
  p.on('close', c => c ? rej(new Error('ffmpeg ' + c)) : res()); p.on('error', rej);
});
const res = K.decodeTracks(K.makeCode(fx.count), tr.tracks, nF);
const proj = (f, id) => { const P = fx.P[f], X = fx.points[id]; const u = P[0] * X[0] + P[1] * X[1] + P[2] * X[2] + P[3], v = P[4] * X[0] + P[5] * X[1] + P[6] * X[2] + P[7], w = P[8] * X[0] + P[9] * X[1] + P[10] * X[2] + P[11]; return [u / w, v / w]; };
const visible = (f, id) => (BigInt('0x' + fx.vis[f]) >> BigInt(id)) & 1n;
let right = 0, wrong = 0, err = 0; const ids = new Set(), wrongIds = new Map();
for (const o of res.obs) {
  const [u, v] = proj(o.f, o.id), e = Math.hypot(o.x - u, o.y - v);
  if (visible(o.f, o.id) && e < 2.5) { right++; err += e; ids.add(o.id); } else { wrong++; wrongIds.set(o.id, (wrongIds.get(o.id) || 0) + 1); }
}
let possible = 0; for (let f = 0; f < nF; f++) possible += [...BigInt('0x' + fx.vis[f]).toString(2)].filter(c => c === '1').length;
const st = res.stats;
console.log(`walk: ${nF} frames, ${(blobsTotal / nF).toFixed(1)} blobs a frame, ${st.tracks} tracks, ${st.cycles} cycles, slot ${st.slotFrames} frames`);
console.log(`      codes read ${st.codesRead}, failed ${st.codesFailed}; IDs found ${ids.size} of ${fx.count}`);
console.log(`      observations: ${right} right (${(right / possible * 100).toFixed(1)}% of all visible LED-frames), ${wrong} wrong (${(wrong / (right + wrong) * 100).toFixed(2)}%), mean error ${(err / right).toFixed(2)} px`);
if (wrongIds.size) console.log('      wrong ids:', [...wrongIds].slice(0, 12).map(([k, v]) => k + 'x' + v).join(' '));
assert.ok(st.cycles >= 15, 'cycles found');
// An LED can only be read if it stays in view for a whole cycle (7 slots, about 45 frames).
const runs = new Array(fx.count).fill(0), cur = new Array(fx.count).fill(0);
for (const hx of fx.vis) { const b = BigInt('0x' + hx); for (let i = 0; i < fx.count; i++) { if ((b >> BigInt(i)) & 1n) { cur[i]++; runs[i] = Math.max(runs[i], cur[i]); } else cur[i] = 0; } }
const readable = runs.filter(r => r >= 45).length;
console.log(`      ${readable} LEDs stay in view long enough to read; ${ids.size} identified (${(ids.size / readable * 100).toFixed(0)}%)`);
assert.ok(ids.size >= 0.85 * readable, 'most readable LEDs identified');
assert.ok(wrong / (right + wrong) < 0.005, 'under 0.5% of observations wrong');
assert.ok(right / possible > 0.7, 'over 70% of all visible LED-frames identified');
console.log('coded: all checks passed');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
