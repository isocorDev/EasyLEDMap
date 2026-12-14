/* EasyLEDMap: 3D capture. The sequence, WLED messages, and decoding of the video frames.
   Pure functions, no DOM. Runs in the browser and in Node. See docs/3d-capture.md. */
(function (root) {
  'use strict';

  /* ---------------------------------------------------------- the sequence */
  const DEFAULTS = { count: 200, period: 300, leadIn: 1500, flash: 1000, gap: 1000, tail: 500, bri: 64, color: [255, 255, 255] };

  /**
   * The capture sequence as a list of events. Each event is what WLED shows from time `t` (ms from
   * the start of the run) until the next event: 'dark', 'flash' (all on) or 'led' (one LED, `i`).
   */
  function schedule(opts) {
    const o = Object.assign({}, DEFAULTS, opts || {}), ev = [];
    let t = 0;
    const push = (k, len, i) => { ev.push(i == null ? { k, t } : { k, i, t }); t += len; };
    push('dark', o.leadIn); push('flash', o.flash); push('dark', o.gap);
    for (let i = 0; i < o.count; i++) push('led', o.period, i);
    push('dark', o.gap); push('flash', o.flash); push('dark', o.tail);
    return { events: ev, total: t, opts: o };
  }

  /* -------------------------------------------------------- WLED messages */
  /** Segments that hold LEDs, from a WLED /json/state reply, with problems that break the index. */
  function readSegments(state, count) {
    const segs = (state && state.seg || []).filter(s => s && s.stop > s.start)
      .map(s => ({ id: s.id, start: s.start, stop: s.stop, rev: !!s.rev, mi: !!s.mi, grp: s.grp || 1, spc: s.spc || 0 }))
      .sort((a, b) => a.start - b.start);
    const warnings = [];
    for (const s of segs) {
      if (s.rev) warnings.push(`Segment ${s.id} is reversed. Turn Reverse off for the capture.`);
      if (s.mi) warnings.push(`Segment ${s.id} is mirrored. Turn Mirror off for the capture.`);
      if (s.grp > 1 || s.spc > 0) warnings.push(`Segment ${s.id} uses grouping or spacing. Set grouping to 1 and spacing to 0.`);
    }
    for (let k = 1; k < segs.length; k++) if (segs[k].start < segs[k - 1].stop) warnings.push(`Segments ${segs[k - 1].id} and ${segs[k].id} overlap.`);
    if (count != null) {
      const missing = [];
      for (let g = 0; g < count; g++) if (!segFor(segs, g)) missing.push(g);
      if (missing.length) warnings.push(`${missing.length} of the ${count} LEDs are in no segment (first is ${missing[0]}). Make one segment cover them all, or lower the LED count.`);
    }
    return { segs, warnings };
  }
  function segFor(segs, g) { for (const s of segs) if (g >= s.start && g < s.stop) return { id: s.id, local: g - s.start }; return null; }
  const hex = c => c.map(v => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('').toUpperCase();

  /** Whole object one colour. Unfreezes each segment and sets the Solid effect. */
  function msgAll(segs, color, bri) {
    const m = { on: true, transition: 0, seg: segs.map(s => ({ id: s.id, on: true, frz: false, fx: 0, col: [color.slice(0, 3), [0, 0, 0], [0, 0, 0]] })) };
    if (bri != null) m.bri = bri;
    return m;
  }
  /** Turn LED `prev` off and LED `cur` on, in one message. Either can be null. */
  function msgStep(segs, prev, cur, color) {
    const by = new Map();
    const add = (g, c) => { if (g == null) return; const f = segFor(segs, g); if (!f) return; if (!by.has(f.id)) by.set(f.id, []); by.get(f.id).push(f.local, c); };
    add(prev, '000000'); add(cur, hex(color));
    return { transition: 0, seg: [...by].map(([id, i]) => ({ id, frz: true, i })) };
  }
  /** The message that puts WLED in the state an event describes. */
  function msgFor(ev, prevEv, segs, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    if (ev.k === 'flash') return msgAll(segs, o.color, o.bri);
    if (ev.k === 'dark') return msgAll(segs, [0, 0, 0], o.bri);
    return msgStep(segs, prevEv && prevEv.k === 'led' ? prevEv.i : null, ev.i, o.color);
  }

  /* -------------------------------------------------------------- timing */
  /**
   * Find the two flashes in a brightness trace (one value per frame). Returns each flash's
   * rising and falling edge in video seconds, the dark and flash levels, and the midpoint level.
   * Edges are interpolated between the two frames that cross the midpoint.
   */
  function findFlashes(times, values) {
    const n = values.length;
    if (n < 4) return null;
    const sorted = Float32Array.from(values).sort();
    const lo = sorted[Math.floor(n * 0.1)], hi = sorted[Math.floor(n * 0.995)];
    if (!(hi - lo > 2)) return null;
    const mid = lo + (hi - lo) * 0.5;
    const runs = [];
    let start = -1;
    for (let k = 0; k <= n; k++) {
      const up = k < n && values[k] > mid;
      if (up && start < 0) start = k;
      if (!up && start >= 0) { runs.push([start, k - 1]); start = -1; }
    }
    const edge = (a, b) => { const va = values[a], vb = values[b]; const f = vb === va ? 0.5 : (mid - va) / (vb - va); return times[a] + (times[b] - times[a]) * Math.max(0, Math.min(1, f)); };
    const flashes = runs.map(([a, b]) => ({
      rise: a > 0 ? edge(a - 1, a) : times[a], fall: b < n - 1 ? edge(b, b + 1) : times[b],
      cutStart: a === 0, cutEnd: b === n - 1
    })).filter(f => f.fall - f.rise > 0.25);
    if (!flashes.length) return null;
    return { lo, hi, mid, start: flashes[0], end: flashes.length > 1 ? flashes[flashes.length - 1] : null, count: flashes.length };
  }

  /**
   * Map from sequence time (ms, as in the log or the nominal schedule) to video time (s).
   * The start flash anchors it. With an end flash too, `drift` is how far the end flash landed
   * from where a 1:1 rate puts it (ms), and the rate is fitted unless `opts.fitRate` is false.
   * Phone and computer clocks agree to well under a frame over a minute, so a large drift means
   * a wrong video or log, or an end flash read from skipped frames, not a rate to correct.
   */
  function timeMap(events, flashes, opts) {
    const fitRate = !(opts && opts.fitRate === false);
    const fl = events.filter(e => e.k === 'flash');
    if (!fl.length || !flashes || !flashes.start) return null;
    const t0 = fl[0].t, v0 = flashes.start.rise;
    let rate = 1, drift = null;
    if (fl.length > 1 && flashes.end && flashes.end !== flashes.start) {
      const dSeq = (fl[fl.length - 1].t - t0) / 1000, dVid = flashes.end.rise - v0;
      drift = (dVid - dSeq) * 1000;
      if (fitRate && dSeq > 1 && Math.abs(dVid / dSeq - 1) < 0.05) rate = dVid / dSeq;
    }
    return { toVideo: t => v0 + (t - t0) / 1000 * rate, rate, drift };
  }

  /** For every LED, the video time window to read it in: the middle of its step. */
  function stepWindows(events, map, from, to) {
    from = from == null ? 0.3 : from; to = to == null ? 0.75 : to;
    const out = [];
    for (let k = 0; k < events.length; k++) {
      const e = events[k];
      if (e.k !== 'led') continue;
      const next = events[k + 1], a = map.toVideo(e.t), b = map.toVideo(next ? next.t : e.t + 300);
      out.push({ i: e.i, a: a + (b - a) * from, b: a + (b - a) * to, start: a, end: b });
    }
    return out;
  }
  /** The window for the dark reference: the middle of the dark gap after the start flash. */
  function darkWindow(events, map) {
    const k = events.findIndex(e => e.k === 'flash');
    if (k < 0 || !events[k + 1] || !events[k + 2]) return null;
    const a = map.toVideo(events[k + 1].t), b = map.toVideo(events[k + 2].t);
    return { a: a + (b - a) * 0.3, b: a + (b - a) * 0.85 };
  }
  function flashWindow(events, map) {
    const k = events.findIndex(e => e.k === 'flash');
    if (k < 0 || !events[k + 1]) return null;
    const a = map.toVideo(events[k].t), b = map.toVideo(events[k + 1].t);
    return { a: a + (b - a) * 0.3, b: a + (b - a) * 0.8 };
  }

  /* ---------------------------------------------------------- detection */
  /** Brightness (max channel) of an RGBA frame, added into `acc`. */
  function addFrame(acc, rgba) {
    for (let i = 0, j = 0; i < acc.length; i++, j += 4) {
      const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
      acc[i] += r > g ? (r > b ? r : b) : (g > b ? g : b);
    }
  }
  function meanV(rgba) { let s = 0; const n = rgba.length >> 2; for (let j = 0; j < rgba.length; j += 4) { const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2]; s += r > g ? (r > b ? r : b) : (g > b ? g : b); } return s / n; }

  function boxBlur3(src, w, h) {
    const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
    for (let y = 0; y < h; y++) { const o = y * w; for (let x = 0; x < w; x++) { const l = x > 0 ? src[o + x - 1] : src[o + x], r = x < w - 1 ? src[o + x + 1] : src[o + x]; tmp[o + x] = (l + src[o + x] + r) / 3; } }
    for (let y = 0; y < h; y++) { const u = y > 0 ? -w : 0, d = y < h - 1 ? w : 0, o = y * w; for (let x = 0; x < w; x++) out[o + x] = (tmp[o + x + u] + tmp[o + x] + tmp[o + x + d]) / 3; }
    return out;
  }
  /** Median absolute value of a sample of the plane: a robust noise level. */
  function noiseLevel(P) {
    const step = Math.max(1, Math.floor(P.length / 20000)), s = [];
    for (let i = 0; i < P.length; i += step) s.push(Math.abs(P[i]));
    s.sort((a, b) => a - b);
    return s[s.length >> 1] * 1.4826;
  }

  /**
   * Find the one lit LED in a difference image (step minus background, brightness units).
   * Returns its sub-pixel centre, peak, size, and a confidence from 0 to 1. A low confidence
   * means the LED is treated as missing in this view.
   *   conf = contrast term (peak against noise) x uniqueness term (against the next blob)
   * The next blob is usually a reflection, or two LEDs when the timing is off.
   */
  function findBlob(diff, w, h, opts) {
    const o = Object.assign({ minPeak: 10, minConf: 0.3 }, opts || {});
    const B = boxBlur3(diff, w, h), noise = Math.max(0.5, noiseLevel(B));
    let pk = -Infinity, pi = 0;
    for (let i = 0; i < B.length; i++) if (B[i] > pk) { pk = B[i]; pi = i; }
    const px = pi % w, py = (pi / w) | 0;
    // Region: connected pixels above half the peak, within a bounded radius.
    const thr = pk * 0.5, maxR = Math.max(12, Math.round(Math.min(w, h) * 0.04));
    const seen = new Uint8Array(B.length), stack = [pi]; seen[pi] = 1;
    let sw = 0, sx = 0, sy = 0, area = 0, rMax = 0;
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i / w) | 0, v = B[i] - thr;
      sw += v; sx += v * x; sy += v * y; area++;
      rMax = Math.max(rMax, Math.hypot(x - px, y - py));
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (seen[j] || B[j] <= thr || Math.abs(nx - px) > maxR || Math.abs(ny - py) > maxR) continue;
        seen[j] = 1; stack.push(j);
      }
    }
    const cx = sx / sw, cy = sy / sw;
    // Next blob: the highest point outside a guard ring round this one.
    const guard = Math.max(8, rMax * 3), g2 = guard * guard;
    let pk2 = 0, p2 = -1;
    for (let i = 0; i < B.length; i++) {
      if (B[i] <= pk2) continue;
      const x = i % w, y = (i / w) | 0;
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) < g2) continue;
      pk2 = B[i]; p2 = i;
    }
    const snr = pk / noise, ratio = pk > 0 ? pk2 / pk : 1;
    const cContrast = Math.max(0, Math.min(1, (snr - 5) / 15));
    const cUnique = Math.max(0, Math.min(1, (1 - ratio) / 0.5));
    const conf = pk < o.minPeak ? 0 : cContrast * cUnique;
    return {
      x: cx, y: cy, peak: pk, area, snr, ratio, conf, ok: conf >= o.minConf,
      second: p2 >= 0 ? { x: p2 % w, y: (p2 / w) | 0, peak: pk2 } : null
    };
  }

  /**
   * Streaming decoder for one view. Feed it frames in time order once the windows are known.
   * Each LED is read against a local background: per pixel, the lower of the two neighbouring
   * steps (neither has this LED lit), or the dark frame at the ends. That cancels slow changes
   * in room light. Call `finish()` after the last frame.
   */
  function makeDecoder(w, h, windows, dark, opts) {
    const n = w * h, steps = windows.slice().sort((p, q) => p.a - q.a);
    const avg = new Array(steps.length).fill(undefined), results = new Array(steps.length).fill(null);
    let k = 0, cur = null, curN = 0;
    function decode(pos) {
      if (pos < 0 || pos >= steps.length || results[pos]) return;
      const A = avg[pos], i = steps[pos].i;
      if (!A) { results[pos] = { i, ok: false, conf: 0, frames: 0, noFrames: true }; return; }
      const prev = avg[pos - 1] || null, next = avg[pos + 1] || null, D = new Float32Array(n);
      for (let p = 0; p < n; p++) {
        let bg;
        if (prev && next) bg = Math.min(prev[p], next[p]);
        else if (prev || next) bg = Math.min((prev || next)[p], dark ? dark[p] : Infinity);
        else bg = dark ? dark[p] : 0;
        D[p] = A[p] - bg;
      }
      const r = findBlob(D, w, h, opts);
      r.i = i; r.frames = A.frames;
      results[pos] = r;
    }
    function closeStep() {
      if (cur && curN) { for (let p = 0; p < n; p++) cur[p] /= curN; cur.frames = curN; avg[k] = cur; } else avg[k] = null;
      cur = null; curN = 0;
      decode(k - 1);
      if (k >= 2) avg[k - 2] = undefined;   // no longer needed as a neighbour
      k++;
    }
    return {
      /** Is a frame at video time `t` needed? Closes any steps that `t` has passed. */
      wants(t) { while (k < steps.length && t > steps[k].b) closeStep(); return k < steps.length && t >= steps[k].a; },
      add(t, rgba) {
        if (!this.wants(t)) return;
        if (!cur) cur = new Float32Array(n);
        addFrame(cur, rgba); curN++;
      },
      finish() {
        while (k < steps.length) closeStep();
        decode(steps.length - 1);
        return results.slice().sort((p, q) => p.i - q.i);
      },
      get pending() { return steps.length - k; }
    };
  }

  const api = { DEFAULTS, schedule, readSegments, segFor, msgAll, msgStep, msgFor, findFlashes, timeMap, stepWindows, darkWindow, flashWindow, addFrame, meanV, findBlob, makeDecoder };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.LM = root.LM || {}; root.LM.capture = api; }
})(typeof window !== 'undefined' ? window : globalThis);
