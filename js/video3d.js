/* EasyLEDMap: decoding a capture video in the browser. See docs/3d-capture.md. */
(function (root) {
  'use strict';
  const C = root.LM.capture;

  const once = (el, ev) => new Promise((res, rej) => {
    const ok = () => { el.removeEventListener('error', bad); res(); };
    const bad = () => { el.removeEventListener(ev, ok); rej(new Error('This video cannot be played in this browser. On iPhone, record with Settings > Camera > Formats > Most Compatible.')); };
    el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', bad, { once: true });
  });

  /**
   * Play `video` from `from` to `to` (seconds) at `rate`, calling `onFrame(t)` for every frame the
   * browser presents. `t` is the frame's own media time. Slow handlers make it skip frames,
   * which is fine here.
   */
  async function play(video, from, to, rate, onFrame, signal) {
    if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) throw new Error('This browser cannot read video frame by frame. Use a current Chrome, Edge, Safari or Firefox.');
    video.pause();
    video.playbackRate = rate;
    if (Math.abs(video.currentTime - from) > 1e-3) { video.currentTime = from; await once(video, 'seeked'); }
    return new Promise((res, rej) => {
      let stopped = false, last = -1, watchdog;
      const stop = err => { if (stopped) return; stopped = true; clearInterval(watchdog); video.pause(); err ? rej(err) : res(); };
      const cb = (now, meta) => {
        if (stopped) return;
        const t = meta.mediaTime;
        try { if (t > last) { last = t; onFrame(t); } } catch (e) { return stop(e); }
        if (t >= to || video.ended) return stop();
        video.requestVideoFrameCallback(cb);
      };
      video.requestVideoFrameCallback(cb);
      video.addEventListener('ended', () => setTimeout(() => stop(), 50), { once: true });
      if (signal) signal.addEventListener('abort', () => stop(new DOMException('Stopped', 'AbortError')), { once: true });
      // Browsers stop sending frames to a hidden tab. Say so instead of hanging.
      let quiet = 0, seen = -1;
      watchdog = setInterval(() => { if (last === seen) { quiet++; if (quiet > 20 && !document.hidden) stop(new Error('The video stopped playing.')); } else { quiet = 0; seen = last; } }, 500);
      video.play().catch(stop);
    });
  }

  /**
   * Decode one view's video.
   *   events: the run's log (or the nominal schedule) as made by LM.capture
   *   opts.workLong: long side of the working frame in px
   *   opts.onProgress(stage, fraction, text)
   * Returns detections in working-frame pixels plus what is needed to check and redo them.
   */
  async function decodeView(file, events, opts) {
    opts = Object.assign({ workLong: 1920, minConf: 0.3 }, opts || {});
    const prog = opts.onProgress || (() => {}), signal = opts.signal;
    const url = URL.createObjectURL(file), video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = url;
    // Some browsers only decode frames for a video that is in the page.
    video.style.cssText = 'position:fixed;left:-10000px;top:0;width:320px;height:180px;opacity:0;pointer-events:none';
    document.body.append(video);
    try {
      await once(video, 'loadedmetadata');
      const vw = video.videoWidth, vh = video.videoHeight, dur = video.duration;
      if (!vw || !vh) throw new Error('This video has no picture this browser can read.');
      const sc = Math.min(1, opts.workLong / Math.max(vw, vh)), W = Math.round(vw * sc), H = Math.round(vh * sc);
      const tiny = document.createElement('canvas'); tiny.width = 64; tiny.height = Math.max(8, Math.round(64 * vh / vw));
      const tctx = tiny.getContext('2d', { willReadFrequently: true });
      const full = document.createElement('canvas'); full.width = W; full.height = H;
      const fctx = full.getContext('2d', { willReadFrequently: true });
      const tinyMean = () => { tctx.drawImage(video, 0, 0, tiny.width, tiny.height); return C.meanV(tctx.getImageData(0, 0, tiny.width, tiny.height).data); };

      // Pass 1: a quick look at overall brightness to find the two flashes.
      const times = [], trace = [];
      await play(video, 0, dur, 4, t => { times.push(t); trace.push(tinyMean()); prog('scan', t / dur, 'Finding the flashes'); }, signal);
      let fl = C.findFlashes(times, trace);
      if (!fl) throw new Error('No flashes found. Was the video recorded while the capture ran, with the tree in frame?');
      let map = C.timeMap(events, fl, { fitRate: false });
      if (!map) throw new Error('No flash in the log to line the video up with.');

      // Pass 2: normal speed from just before the start flash. Pin the flash edge to the frame,
      // then build the dark frame and read every LED.
      const from = Math.max(0, fl.start.rise - 0.6), wins0 = C.stepWindows(events, map);
      const lastT = Math.max(wins0.length ? wins0[wins0.length - 1].end + 0.3 : 0, fl.end ? fl.end.rise + 0.6 : 0) || dur;
      let refined = false, endRefined = false, prevT = null, prevV = null, dw = null, fw = null, dark = null, darkN = 0, dec = null, bg = null, wins = wins0;
      const n = W * H, dark0 = new Float32Array(n);
      const grab = () => { fctx.drawImage(video, 0, 0, W, H); return fctx.getImageData(0, 0, W, H).data; };
      const setup = () => { dw = C.darkWindow(events, map); fw = C.flashWindow(events, map); wins = C.stepWindows(events, map); };
      setup();
      await play(video, from, Math.min(dur, lastT), 1, t => {
        if (!refined) {
          const v = tinyMean();
          if (prevV != null && prevV <= fl.mid && v > fl.mid && t > fl.start.rise - 0.6 && t < fl.start.rise + 0.6) {
            const f = (fl.mid - prevV) / (v - prevV);
            fl = Object.assign({}, fl, { start: Object.assign({}, fl.start, { rise: prevT + (t - prevT) * f, refined: true }) });
            map = C.timeMap(events, fl, { fitRate: false }); setup(); refined = true;
          } else if (t > fl.start.rise + 0.6) refined = true;   // keep the pass 1 edge
          prevT = t; prevV = v;
        } else if (fl.end && !endRefined && t > fl.end.rise - 0.6) {
          // The closing flash, pinned to the frame too, for the drift check only.
          const v = tinyMean();
          if (prevV != null && prevT >= fl.end.rise - 0.6 && prevV <= fl.mid && v > fl.mid) {
            const f = (fl.mid - prevV) / (v - prevV);
            fl = Object.assign({}, fl, { end: Object.assign({}, fl.end, { rise: prevT + (t - prevT) * f, refined: true }) });
            endRefined = true;
          } else if (t > fl.end.rise + 0.6) endRefined = true;
          prevT = t; prevV = v;
        }
        if (!bg && fw && t >= (fw.a + fw.b) / 2 && t <= fw.b) { fctx.drawImage(video, 0, 0, W, H); bg = full.toDataURL('image/jpeg', 0.75); }
        if (dw && t >= dw.a && t <= dw.b) { C.addFrame(dark0, grab()); darkN++; }
        else if (dw && t > dw.b && !dark) {
          dark = dark0; if (darkN) for (let i = 0; i < n; i++) dark[i] /= darkN;
          dec = C.makeDecoder(W, H, wins, darkN ? dark : null, { minConf: opts.minConf });
        }
        if (dec && dec.wants(t)) dec.add(t, grab());
        if (dec) prog('read', 1 - dec.pending / Math.max(1, wins.length), `Reading LED ${Math.min(wins.length, wins.length - dec.pending + 1)} of ${wins.length}`);
      }, signal);
      if (!dec) throw new Error('The video ends before the LEDs start. Record the whole run.');
      const res = dec.finish();
      map = C.timeMap(events, fl, { fitRate: false });
      const dets = res.map(r => r.noFrames ? { i: r.i, ok: false, conf: 0, noFrames: true } : {
        i: r.i, x: +r.x.toFixed(2), y: +r.y.toFixed(2), conf: +r.conf.toFixed(3), peak: +r.peak.toFixed(1), ratio: +r.ratio.toFixed(3), area: r.area, frames: r.frames
      });
      const warnings = [];
      if (!fl.end || fl.count < 2) warnings.push('Only one flash found, so drift could not be checked. Record until the closing flash.');
      if (map.drift != null && Math.abs(map.drift) > (events.find(e => e.k === 'led') ? 75 : 1e9)) warnings.push(`The closing flash landed ${Math.round(map.drift)} ms from where the log puts it. Check that this video belongs to this run.`);
      const noFr = dets.filter(d => d.noFrames).length;
      if (noFr) warnings.push(`${noFr} LEDs had no frames to read. The browser dropped frames: close other tabs and decode again.`);
      return {
        video: { name: file.name, w: vw, h: vh, duration: +dur.toFixed(3) }, work: { w: W, h: H },
        flashes: { start: +fl.start.rise.toFixed(4), end: fl.end ? +fl.end.rise.toFixed(4) : null, refined: !!fl.start.refined },
        rate: +map.rate.toFixed(6), drift: map.drift == null ? null : Math.round(map.drift), dets, bg, warnings
      };
    } finally {
      video.pause(); video.removeAttribute('src'); video.load(); video.remove(); URL.revokeObjectURL(url);
    }
  }

  root.LM = root.LM || {};
  root.LM.video3d = { decodeView };
})(window);
