/* EasyLEDMap: walk-around capture with a colour code. Every LED shows its own ID as a repeating
   sequence of red, green and blue, with an all-white slot to mark the start of each cycle. A
   handheld video is then decoded by following each LED from frame to frame and reading its
   colours. Pure functions, no DOM. Runs in the browser and in Node. See docs/3d-capture.md.

   Cycle layout:  [W] d1 d2 ... dD c
     W     all LEDs white: marks the start of a cycle
     d1..  base 3 digits of the LED's scrambled ID, 0 = red, 1 = green, 2 = blue
     c     check digit: sum of the digits mod 3
   Slot boundaries are found from the video (many LEDs change colour at once), so a digit can
   repeat and network timing jitter does not matter. */
(function (root) {
  'use strict';

  const R = 0, G = 1, B = 2, W = 3;
  const RGB = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
  const NAMES = ['R', 'G', 'B', 'W'];

  function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }
  /**
   * The code for `count` LEDs. IDs are scrambled (multiplied by a constant mod 3^D) so that
   * neighbouring LEDs, which sit close in the picture, get very different codes. Then a tracker
   * that swaps two neighbours reads a code that fails the check.
   */
  function makeCode(count) {
    let D = 1; while (Math.pow(3, D) < count) D++;
    const M = Math.pow(3, D);
    let mult = Math.round(M * 0.3819660113) | 1;   // golden ratio spread, odd
    while (gcd(mult, M) !== 1) mult += 2;
    let inv = 1; while ((inv * mult) % M !== 1) inv++;
    return { count, D, M, mult, inv, slots: D + 2 };
  }
  function encode(code, id) {
    let v = (id * code.mult) % code.M; const d = [];
    for (let k = 0; k < code.D; k++) { d.unshift(v % 3); v = Math.floor(v / 3); }
    d.push(d.reduce((a, b) => a + b, 0) % 3);
    return d;                                       // D digits then the check
  }
  /** Digits (D + check) back to an ID, or -1 if the check fails or the ID is out of range. */
  function decode(code, digits) {
    if (digits.length !== code.D + 1 || digits.some(x => x < 0 || x > 2)) return -1;
    const data = digits.slice(0, code.D);
    if (data.reduce((a, b) => a + b, 0) % 3 !== digits[code.D]) return -1;
    let v = 0; for (const x of data) v = v * 3 + x;
    const id = (v * code.inv) % code.M;
    return id < code.count ? id : -1;
  }
  /** Colour class of every LED in slot `s` of a cycle (0 is the white slot). */
  function slotClasses(code, s) {
    const out = new Uint8Array(code.count);
    for (let id = 0; id < code.count; id++) out[id] = s === 0 ? W : encode(code, id)[s - 1];
    return out;
  }

  /* --------------------------------------------------------- blob detection */
  /**
   * Bright spots in an RGBA frame, found as local peaks so that two LEDs whose glows touch are
   * still two spots. Each has a centre (weighted by brightness above half its peak, using only
   * pixels nearer to it than to any other peak), its size, its peak, and its mean colour as
   * chromaticity (r, g, b summing to 1) over its glow, so the coloured halo counts even when the
   * core is clipped to white.
   */
  function detectBlobs(rgba, w, h, opts) {
    const o = Object.assign({ thr: 60, r: 4, sep: 3 }, opts || {});
    const n = w * h, V = new Float32Array(n), Bv = new Float32Array(n), tmp = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) { const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2]; V[i] = r > g ? (r > b ? r : b) : (g > b ? g : b); }
    // 3 x 3 box blur breaks the flat tops of clipped cores so each has one highest point
    for (let y = 0; y < h; y++) { const q = y * w; for (let x = 1; x < w - 1; x++) tmp[q + x] = V[q + x - 1] + V[q + x] + V[q + x + 1]; }
    for (let y = 1; y < h - 1; y++) { const q = y * w; for (let x = 1; x < w - 1; x++) Bv[q + x] = (tmp[q + x - w] + tmp[q + x] + tmp[q + x + w]) / 9; }
    const peaks = [];
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const i = y * w + x, v = Bv[i];
      if (v < o.thr) continue;
      if (v < Bv[i - 1] || v <= Bv[i + 1] || v < Bv[i - w] || v <= Bv[i + w] || v < Bv[i - w - 1] || v <= Bv[i + w + 1] || v < Bv[i - w + 1] || v <= Bv[i + w - 1]) continue;
      peaks.push({ x, y, v });
    }
    peaks.sort((p, q) => q.v - p.v);
    const keep = [], s2 = o.sep * o.sep;
    for (const p of peaks) if (!keep.some(k => (k.x - p.x) ** 2 + (k.y - p.y) ** 2 < s2)) keep.push(p);
    // nearest-peak lookup for the pixels round each peak
    const R = o.r, near = (x, y, self) => { let bd = Infinity, bk = null; for (const k of keep) { if (Math.abs(k.x - x) > R * 2 || Math.abs(k.y - y) > R * 2) continue; const d = (k.x - x) ** 2 + (k.y - y) ** 2; if (d < bd) { bd = d; bk = k; } } return bk === self; };
    const crowd = keep.map(p => keep.filter(k => k !== p && Math.abs(k.x - p.x) <= R * 2 && Math.abs(k.y - p.y) <= R * 2).length);
    const blobs = [];
    keep.forEach((p, pi) => {
      const half = p.v * 0.5;
      let sw = 0, sx = 0, sy = 0, area = 0, cr = 0, cg = 0, cb = 0;
      for (let dy = -R - 1; dy <= R + 1; dy++) for (let dx = -R - 1; dx <= R + 1; dx++) {
        const x = p.x + dx, y = p.y + dy; if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const d2 = dx * dx + dy * dy; if (d2 > (R + 1) * (R + 1)) continue;
        if (crowd[pi] && !near(x, y, p)) continue;
        const i = y * w + x, j = i * 4;
        if (V[i] >= o.thr * 0.5) { cr += rgba[j]; cg += rgba[j + 1]; cb += rgba[j + 2]; }
        if (d2 <= R * R && Bv[i] > half) { const wt = Bv[i] - half; sw += wt; sx += wt * x; sy += wt * y; area++; }
      }
      if (!sw) return;
      const t = cr + cg + cb || 1;
      blobs.push({ x: sx / sw, y: sy / sw, area, peak: p.v, c: [cr / t, cg / t, cb / t], crowd: crowd[pi] });
    });
    return blobs;
  }

  /* ------------------------------------------------------- colour classes */
  // Starting centres, as a phone tends to see LEDs: red as orange, green as mint, blue as cyan.
  const SEED = [[0.62, 0.28, 0.10], [0.20, 0.52, 0.28], [0.12, 0.33, 0.55], [0.37, 0.34, 0.29]];
  /** Fit four colour centres (R, G, B, W) to the observed blob colours with a few rounds of k-means. */
  function fitColors(samples, rounds) {
    const C = SEED.map(c => c.slice());
    for (let it = 0; it < (rounds || 8); it++) {
      const acc = C.map(() => [0, 0, 0, 0]);
      for (const s of samples) { const k = nearest(C, s); acc[k][0] += s[0]; acc[k][1] += s[1]; acc[k][2] += s[2]; acc[k][3]++; }
      for (let k = 0; k < 4; k++) if (acc[k][3] > 3) C[k] = [acc[k][0] / acc[k][3], acc[k][1] / acc[k][3], acc[k][2] / acc[k][3]];
    }
    // Name the centres: the greyest is white; the other three go to R, G, B in the order that
    // gives each the most of its own channel.
    const grey = C.map(c => Math.hypot(c[0] - 1 / 3, c[1] - 1 / 3, c[2] - 1 / 3));
    const wk = grey.indexOf(Math.min(...grey)), rest = [0, 1, 2, 3].filter(k => k !== wk);
    const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    let best = null, bs = -Infinity;
    for (const p of perms) { const sc = C[rest[p[0]]][0] + C[rest[p[1]]][1] + C[rest[p[2]]][2]; if (sc > bs) { bs = sc; best = p; } }
    return [C[rest[best[0]]], C[rest[best[1]]], C[rest[best[2]]], C[wk]];
  }
  function nearest(C, s) { let bk = 0, bd = Infinity; for (let k = 0; k < C.length; k++) { const d = (C[k][0] - s[0]) ** 2 + (C[k][1] - s[1]) ** 2 + (C[k][2] - s[2]) ** 2; if (d < bd) { bd = d; bk = k; } } return bk; }

  /* ---------------------------------------------------------------- tracking */
  /**
   * Follow blobs from frame to frame. A global shift (the camera moving) is estimated first from
   * mutual nearest neighbours, then every track is matched greedily to the nearest blob within
   * `gate` px of where it should be. Tracks survive `maxGap` frames without a match.
   */
  function makeTracker(opts) {
    const o = Object.assign({ gate: 8, maxGap: 3 }, opts || {});
    const live = [], all = [];
    let nextId = 0;
    function step(f, blobs) {
      // global shift from mutual nearest neighbours
      const cand = live.filter(t => f - t.lastF <= o.maxGap);
      const dx = [], dy = [];
      for (const t of cand) {
        let bi = -1, bd = Infinity;
        for (let j = 0; j < blobs.length; j++) { const d = (blobs[j].x - t.x - t.vx) ** 2 + (blobs[j].y - t.y - t.vy) ** 2; if (d < bd) { bd = d; bi = j; } }
        if (bi >= 0 && bd < (o.gate * 3) ** 2) { dx.push(blobs[bi].x - t.x); dy.push(blobs[bi].y - t.y); }
      }
      const med = a => { if (!a.length) return 0; const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1]; };
      const gx = med(dx), gy = med(dy);
      const pairs = [];
      for (let ti = 0; ti < cand.length; ti++) {
        const t = cand[ti], px = t.x + gx, py = t.y + gy, g = o.gate * (1 + 0.5 * (f - t.lastF - 1));
        for (let j = 0; j < blobs.length; j++) { const d = Math.hypot(blobs[j].x - px, blobs[j].y - py); if (d < g) pairs.push([d, ti, j]); }
      }
      pairs.sort((p, q) => p[0] - q[0]);
      const usedT = new Set(), usedB = new Set();
      for (const [, ti, j] of pairs) {
        if (usedT.has(ti) || usedB.has(j)) continue;
        usedT.add(ti); usedB.add(j);
        const t = cand[ti], b = blobs[j];
        t.vx = b.x - t.x; t.vy = b.y - t.y; t.x = b.x; t.y = b.y; t.lastF = f;
        t.obs.push({ f, x: b.x, y: b.y, c: b.c, area: b.area });
      }
      for (let j = 0; j < blobs.length; j++) {
        if (usedB.has(j)) continue;
        const b = blobs[j], t = { tid: nextId++, x: b.x, y: b.y, vx: gx, vy: gy, lastF: f, obs: [{ f, x: b.x, y: b.y, c: b.c, area: b.area }] };
        live.push(t); all.push(t);
      }
      for (let k = live.length - 1; k >= 0; k--) if (f - live[k].lastF > o.maxGap) live.splice(k, 1);
      return { gx, gy };
    }
    return { step, tracks: all };
  }

  /* ---------------------------------------------------------------- decoding */
  /**
   * Turn tracks into identified LED observations.
   *  1. Fit the colour centres and classify every observation.
   *  2. Slot boundaries: frames where many tracked LEDs change class at once.
   *  3. White slots (most LEDs white) give every slot its phase in the cycle.
   *  4. Any run of D + 2 consecutive slots on one track holds its whole code once, rotated. Each
   *     such window that reads a valid code is a vote. A track needs only to last that long, from
   *     any starting point.
   *  5. Runs of windows with the same ID become segments; where a track's ID changes (two LEDs
   *     swapped as they crossed in the picture) the overlap is dropped.
   * Returns { obs: [{f, id, x, y}], colors, bounds, slots, cycles, stats }.
   */
  function decodeTracks(code, tracks, nFrames, opts) {
    const o = Object.assign({ minVotes: 2, changeThr: 0.25 }, opts || {});
    const samples = [];
    for (const t of tracks) for (const ob of t.obs) if (samples.length < 60000 || Math.random() < 0.1) samples.push(ob.c);
    const C = fitColors(samples);
    for (const t of tracks) for (const ob of t.obs) ob.k = nearest(C, ob.c);
    // 2. change score per frame
    const seen = new Float32Array(nFrames), changed = new Float32Array(nFrames), white = new Float32Array(nFrames), present = new Float32Array(nFrames);
    for (const t of tracks) {
      for (let i = 0; i < t.obs.length; i++) {
        const ob = t.obs[i]; present[ob.f]++; if (ob.k === W) white[ob.f]++;
        if (i && t.obs[i - 1].f === ob.f - 1) { seen[ob.f]++; if (t.obs[i - 1].k !== ob.k) changed[ob.f]++; }
      }
    }
    const score = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) score[f] = seen[f] >= 4 ? changed[f] / seen[f] : 0;
    // A boundary falls at a local peak of the change score. Rolling shutter can split one change
    // over two frames, so peaks closer than 2 frames merge.
    const bounds = [];
    for (let f = 1; f < nFrames; f++) {
      if (score[f] < o.changeThr) continue;
      if (score[f] < score[f - 1] || (f + 1 < nFrames && score[f] < score[f + 1])) continue;
      if (bounds.length && f - bounds[bounds.length - 1] < 2) { if (score[f] > score[bounds[bounds.length - 1]]) bounds[bounds.length - 1] = f; continue; }
      bounds.push(f);
    }
    // slots between boundaries
    const slots = [];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const a = bounds[k], b = bounds[k + 1];
      let wf = 0, pf = 0; for (let f = a; f < b; f++) { wf += white[f]; pf += present[f]; }
      slots.push({ a, b, white: pf ? wf / pf > 0.6 : false });
    }
    // 3. phase of every slot: 0 for a white slot, then 1..D+1. A stretch between two white slots
    //    with the wrong number of slots (a missed or extra boundary) gets no phase.
    const L = code.D + 2;
    for (const sl of slots) sl.phase = -1;
    const whites = []; slots.forEach((sl, k) => { if (sl.white) whites.push(k); });
    for (let wi = 0; wi < whites.length; wi++) {
      const k = whites[wi], nextW = wi + 1 < whites.length ? whites[wi + 1] : null;
      if (nextW != null && nextW - k !== L) { slots[k].phase = 0; continue; }
      for (let j = 0; j < L && k + j < slots.length; j++) slots[k + j].phase = j;
    }
    // before the first white slot, count back from it
    if (whites.length) for (let j = 1; j <= L && whites[0] - j >= 0; j++) slots[whites[0] - j].phase = L - j;
    const cycles = whites.length;
    // 4. windows: any L consecutive slots a track covers hold its whole code once, in some
    //    rotation, plus a white slot that must read white. Each one is a vote.
    const slotClass = (byF, s) => {
      const n = [0, 0, 0, 0]; let tot = 0;
      const a = s.b - s.a > 2 ? s.a + 1 : s.a, b = s.b - s.a > 2 ? s.b - 1 : s.b;
      for (let f = a; f < b; f++) { const ob = byF.get(f); if (ob) { n[ob.k]++; tot++; } }
      if (tot < Math.min(2, b - a)) return -1;
      const best = n.indexOf(Math.max(...n));
      return n[best] / tot >= 0.6 ? best : -1;
    };
    let good = 0, bad = 0;
    const segs = [];
    for (const t of tracks) {
      const f0 = t.obs[0].f, f1 = t.obs[t.obs.length - 1].f;
      if (f1 - f0 < L * 2) continue;
      const byF = new Map(t.obs.map(ob => [ob.f, ob]));
      const ks = []; for (let k = 0; k < slots.length; k++) if (slots[k].a >= f0 && slots[k].b <= f1 + 1) ks.push(k);
      const cl = ks.map(k => slots[k].phase < 0 ? -1 : slotClass(byF, slots[k]));
      const wins = [];
      for (let j = 0; j + L <= ks.length; j++) {
        if (ks[j + L - 1] - ks[j] !== L - 1) continue;
        const dig = new Array(L - 1).fill(-1); let okW = true, okAll = true;
        for (let q = 0; q < L; q++) {
          const sl = slots[ks[j + q]], c = cl[j + q];
          if (sl.phase < 0 || c < 0) { okAll = false; break; }
          if (sl.phase === 0) { if (c !== W) okW = false; } else { if (c === W) okAll = false; dig[sl.phase - 1] = c; }
        }
        if (!okAll) continue;
        const id = okW ? decode(code, dig) : -1;
        if (id < 0) { bad++; continue; }
        good++; wins.push({ id, a: slots[ks[j]].a, b: slots[ks[j + L - 1]].b - 1 });
      }
      // runs of windows with the same ID become segments
      for (let i = 0; i < wins.length;) {
        let j = i; while (j + 1 < wins.length && wins[j + 1].id === wins[i].id) j++;
        segs.push({ t, id: wins[i].id, n: j - i + 1, a: wins[i].a, b: wins[j].b });
        i = j + 1;
      }
    }
    // A frame claimed by two segments of one track with different IDs is dropped (a swap
    // happened there). Then keep segments with enough windows, and if one LED is claimed by two
    // tracks in the same frame (a reflection decodes too), keep the stronger.
    const obs = [], owner = new Map();
    for (const s of segs) {
      if (s.n < o.minVotes) continue;
      const rival = segs.filter(r => r.t === s.t && r !== s && r.id !== s.id && r.n >= o.minVotes);
      const medA = s.t.medA || (s.t.medA = (() => { const a = s.t.obs.map(ob => ob.area).sort((p, q) => p - q); return a[a.length >> 1]; })());
      for (const ob of s.t.obs) {
        if (ob.f < s.a || ob.f > s.b) continue;
        if (rival.some(r => ob.f >= r.a && ob.f <= r.b)) continue;
        if (ob.area > medA * 1.8) continue;          // merged with a neighbour this frame
        const key = ob.f * 65536 + s.id, cur = owner.get(key);
        if (cur && cur.s.n >= s.n) continue;
        owner.set(key, { s, ob });
      }
    }
    for (const { s, ob } of owner.values()) obs.push({ f: ob.f, id: s.id, x: ob.x, y: ob.y });
    obs.sort((p, q) => p.f - q.f || p.id - q.id);
    const ids = new Set(obs.map(ob => ob.id));
    return {
      obs, colors: C, bounds, slots, cycles,
      stats: { tracks: tracks.length, cycles, codesRead: good, codesFailed: bad, ids: ids.size, count: code.count,
        slotFrames: slots.length ? +(slots.reduce((a, s) => a + s.b - s.a, 0) / slots.length).toFixed(2) : 0 }
    };
  }

  const api = { R, G, B, W, RGB, NAMES, makeCode, encode, decode, slotClasses, detectBlobs, fitColors, nearest, makeTracker, decodeTracks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.LM = root.LM || {}; root.LM.coded = api; }
})(typeof window !== 'undefined' ? window : globalThis);
