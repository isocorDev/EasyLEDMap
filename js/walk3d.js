/* EasyLEDMap: decoding a walk-around video in the browser. See docs/3d-capture.md. */
(function (root) {
  'use strict';
  const K = root.LM.coded;

  const once = (el, ev) => new Promise((res, rej) => {
    const ok = () => { el.removeEventListener('error', bad); res(); };
    const bad = () => { el.removeEventListener(ev, ok); rej(new Error('This video cannot be played in this browser. On iPhone, record with Settings > Camera > Formats > Most Compatible.')); };
    el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', bad, { once: true });
  });

  /**
   * Read a walk-around video: find the LEDs in every frame, follow them, and decode their IDs.
   *   count: LEDs in the pattern (as played)
   *   opts.workLong: long side of the working frame (px), opts.rate: playback rate
   *   opts.keyframes: how many still pictures to keep for checking
   * Every frame must be seen, so it plays at half speed by default and reports frames the
   * browser skipped.
   */
  async function decodeWalk(file, count, opts) {
    opts = Object.assign({ workLong: 1280, rate: 0.5, keyframes: 8, thr: 60 }, opts || {});
    const prog = opts.onProgress || (() => {}), signal = opts.signal;
    if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) throw new Error('This browser cannot read video frame by frame. Use a current Chrome, Edge, Safari or Firefox.');
    const url = URL.createObjectURL(file), video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = url;
    video.style.cssText = 'position:fixed;left:-10000px;top:0;width:320px;height:180px;opacity:0;pointer-events:none';
    document.body.append(video);
    try {
      await once(video, 'loadedmetadata');
      const vw = video.videoWidth, vh = video.videoHeight, dur = video.duration;
      if (!vw || !vh) throw new Error('This video has no picture this browser can read.');
      const sc = Math.min(1, opts.workLong / Math.max(vw, vh)), W = Math.round(vw * sc), H = Math.round(vh * sc);
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      const code = K.makeCode(count), tracker = K.makeTracker({ gate: Math.max(6, 8 * W / 960) });
      const times = [], keyAt = [], keys = [];
      for (let k = 0; k < opts.keyframes; k++) keyAt.push(dur * (k + 0.5) / opts.keyframes);
      let fps = 0, lastT = -1, blobsN = 0;
      await new Promise((res, rej) => {
        let stopped = false, quiet = 0, seen = -1;
        const stop = err => { if (stopped) return; stopped = true; clearInterval(dog); video.pause(); err ? rej(err) : res(); };
        const cb = (now, meta) => {
          if (stopped) return;
          const t = meta.mediaTime;
          try {
            if (t > lastT) {
              // Frame number from the time, so a skipped frame leaves a gap instead of shifting everything.
              if (!fps && times.length >= 8) { const d = []; for (let i = 1; i < times.length; i++) d.push(times[i] - times[i - 1]); d.sort((a, b) => a - b); fps = 1 / d[d.length >> 1]; }
              times.push(t); lastT = t;
              ctx.drawImage(video, 0, 0, W, H);
              const img = ctx.getImageData(0, 0, W, H).data, blobs = K.detectBlobs(img, W, H, { thr: opts.thr });
              blobsN += blobs.length;
              const f = fps ? Math.round(t * fps) : times.length - 1;
              tracker.step(f, blobs);
              if (keys.length < keyAt.length && t >= keyAt[keys.length]) keys.push({ f, t: +t.toFixed(3), src: cv.toDataURL('image/jpeg', 0.7) });
              prog('read', t / dur, `Reading frame ${times.length}`);
            }
          } catch (e) { return stop(e); }
          if (video.ended || t >= dur - 1e-3) return stop();
          video.requestVideoFrameCallback(cb);
        };
        const dog = setInterval(() => { if (lastT === seen) { if (++quiet > 20 && !document.hidden) stop(new Error('The video stopped playing.')); } else { quiet = 0; seen = lastT; } }, 500);
        video.addEventListener('ended', () => setTimeout(() => stop(), 80), { once: true });
        if (signal) signal.addEventListener('abort', () => stop(new DOMException('Stopped', 'AbortError')), { once: true });
        video.playbackRate = opts.rate;
        video.requestVideoFrameCallback(cb);
        video.play().catch(stop);
      });
      prog('decode', 1, 'Decoding the colour code');
      const nF = fps ? Math.round(lastT * fps) + 1 : times.length;
      const res = K.decodeTracks(code, tracker.tracks, nF);
      const expected = fps ? Math.round((times[times.length - 1] - times[0]) * fps) + 1 : times.length;
      const skipped = Math.max(0, expected - times.length);
      const warnings = [];
      if (skipped > expected * 0.02) warnings.push(`The browser skipped ${skipped} of ${expected} frames. Close other tabs and read again, or lower the speed.`);
      if (res.stats.cycles < 3) warnings.push('The colour code was hardly found. Was the pattern playing, with the LEDs in frame and the exposure low?');
      const perId = new Map(); for (const o of res.obs) perId.set(o.id, (perId.get(o.id) || 0) + 1);
      return {
        video: { name: file.name, w: vw, h: vh, duration: +dur.toFixed(3), fps: +fps.toFixed(3), frames: nF, skipped },
        work: { w: W, h: H }, keys, warnings, stats: Object.assign(res.stats, { blobsPerFrame: +(blobsN / Math.max(1, times.length)).toFixed(1) }),
        colors: res.colors.map(c => c.map(v => +v.toFixed(3))),
        // compact: [frame, id, x, y] with positions to 0.01 px
        obs: res.obs.map(o => [o.f, o.id, Math.round(o.x * 100) / 100, Math.round(o.y * 100) / 100]),
        perId: [...perId].sort((a, b) => a[0] - b[0])
      };
    } finally {
      video.pause(); video.removeAttribute('src'); video.load(); video.remove(); URL.revokeObjectURL(url);
    }
  }

  root.LM = root.LM || {};
  root.LM.walk3d = { decodeWalk };
})(window);
