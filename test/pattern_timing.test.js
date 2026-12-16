// Pattern timing against a WLED that answers slower than the pattern asks. Run: node test/pattern_timing.test.js
const assert = require('assert'); const vm = require('vm'); const fs = require('fs');
const sandbox = { window: {}, performance, setTimeout, clearTimeout, DOMException: globalThis.DOMException, console };
sandbox.window = sandbox; vm.createContext(sandbox);
for (const f of ['js/capture.js', 'js/coded.js', 'js/wled.js']) vm.runInContext(fs.readFileSync(__dirname + '/../' + f, 'utf8'), sandbox);
const W = sandbox.LM.wled, sends = [];
const fake = delay => ({ mode: 'http', state: async () => ({ seg: [{ id: 0, start: 0, stop: 20 }] }), send: async m => { sends.push(performance.now()); await new Promise(r => setTimeout(r, delay)); } });
(async () => {
  for (const [delay, period] of [[130, 100], [20, 100]]) {
    sends.length = 0;
    const ac = new AbortController(); setTimeout(() => ac.abort(), 2000);
    const r = await W.runPattern(fake(delay), 20, { period, bri: 64 }, { signal: ac.signal });
    const gaps = []; for (let k = 2; k < sends.length - 1; k++) gaps.push(sends[k] - sends[k - 1]);
    const min = Math.min(...gaps);
    console.log(`WLED ${delay} ms, asked ${period} ms: ${r.rate.toFixed(1)} colours/s, shortest colour ${min.toFixed(0)} ms, send ${r.sendMs.toFixed(0)} ms`);
    assert.ok(min >= period - 5, 'no colour shorter than asked');
    assert.ok(min >= delay - 5, 'never faster than WLED answers');
    assert.ok(Math.abs(r.rate - 1000 / Math.max(period, delay)) < 1, 'rate is the real rate');
  }
  console.log('pattern timing: all checks passed');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
