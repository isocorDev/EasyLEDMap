/* EasyLEDMap: talking to WLED, and running the 3D capture sequence. Browser only. */
(function (root) {
  'use strict';
  const C = root.LM.capture;

  function cleanHost(h) { return String(h || '').trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''); }

  /**
   * A connection to one WLED controller. JSON over HTTP first. If the browser refuses that (no
   * reply, or a CORS block), it switches to WLED's WebSocket, which carries the same JSON.
   */
  function connect(hostIn) {
    const host = cleanHost(hostIn), base = 'http://' + host;
    let mode = 'http', ws = null, wsWait = [];
    async function http(path, body) {
      const r = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' } : { cache: 'no-store' });
      if (!r.ok) throw new Error(`WLED answered ${r.status} for ${path}`);
      return r.json();
    }
    function openWs() {
      if (ws && ws.readyState <= 1) return ws.readyState === 1 ? Promise.resolve(ws) : new Promise((res, rej) => { ws.addEventListener('open', () => res(ws), { once: true }); ws.addEventListener('error', rej, { once: true }); });
      return new Promise((res, rej) => {
        ws = new WebSocket('ws://' + host + '/ws');
        const t = setTimeout(() => rej(new Error('No answer from ' + host)), 4000);
        ws.onopen = () => { clearTimeout(t); res(ws); };
        ws.onerror = () => { clearTimeout(t); rej(new Error('Could not reach ' + host)); };
        ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } const w = wsWait; wsWait = []; w.forEach(f => f(m)); };
      });
    }
    async function wsAsk(msg) {
      const s = await openWs();
      return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('WLED did not answer')), 3000); wsWait.push(m => { clearTimeout(t); res(m); }); s.send(JSON.stringify(msg)); });
    }
    const conn = {
      host, get mode() { return mode; },
      async state() {
        if (mode === 'http') { try { return await http('/json/state'); } catch (e) { if (!(e instanceof TypeError)) throw e; mode = 'ws'; } }
        const m = await wsAsk({ v: true }); return m.state || m;
      },
      async info() {
        if (mode === 'http') { try { return await http('/json/info'); } catch (e) { if (!(e instanceof TypeError)) throw e; mode = 'ws'; } }
        const m = await wsAsk({ v: true }); return m.info || {};
      },
      /** Send a state change. Resolves when WLED has taken it (HTTP reply), or once sent (WebSocket). */
      async send(msg) {
        if (mode === 'http') { try { await http('/json/state', msg); return; } catch (e) { if (!(e instanceof TypeError)) throw e; mode = 'ws'; } }
        const s = await openWs(); s.send(JSON.stringify(msg));
      },
      close() { if (ws) try { ws.close(); } catch (_) {} }
    };
    return conn;
  }

  /** The saved state, cleaned so sending it back puts WLED as it was without restarting a playlist. */
  function restoreMsg(saved) {
    const m = JSON.parse(JSON.stringify(saved || {}));
    delete m.ps; delete m.pl; delete m.nl; delete m.udpn; delete m.lor;
    m.transition = 0;
    if (Array.isArray(m.seg)) m.seg.forEach(s => { s.frz = false; });
    return m;
  }

  const sleep = (ms, signal) => new Promise((res, rej) => {
    if (signal && signal.aborted) return rej(new DOMException('Stopped', 'AbortError'));
    const t = setTimeout(res, Math.max(0, ms));
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Stopped', 'AbortError')); }, { once: true });
  });

  /**
   * Run the capture sequence. Saves WLED's state first and always puts it back.
   * Returns the log: every event with the time WLED took it (ms from the start of the run).
   */
  async function runSequence(conn, opts, hooks) {
    hooks = hooks || {};
    const saved = await conn.state(), { segs, warnings } = C.readSegments(saved, opts.count);
    if (!segs.length) throw new Error('WLED reports no segments with LEDs in them.');
    const sch = C.schedule(opts), events = sch.events, log = [];
    let k = 0;
    try {
      const t0 = performance.now();
      for (; k < events.length; k++) {
        const ev = events[k];
        await sleep(t0 + ev.t - performance.now(), hooks.signal);
        const sent = performance.now() - t0;
        await conn.send(C.msgFor(ev, events[k - 1], segs, sch.opts));
        const t = performance.now() - t0;
        log.push(Object.assign({}, ev, { t: Math.round(t * 10) / 10, sent: Math.round(sent * 10) / 10 }));
        if (hooks.onEvent) hooks.onEvent(ev, k, events.length);
      }
    } finally {
      try { await conn.send(restoreMsg(saved)); } catch (_) { /* best effort */ }
    }
    const late = log.filter((e, i) => e.t - events[i].t > (sch.opts.period * 0.5)).length;
    return {
      events: log, opts: { count: sch.opts.count, period: sch.opts.period, bri: sch.opts.bri, color: sch.opts.color },
      transport: conn.mode, segs, warnings, late, at: new Date().toISOString()
    };
  }

  /** Light one LED for a moment, then put WLED back. For checking the index before a run. */
  async function testLed(conn, index, opts, ms) {
    const saved = await conn.state(), { segs } = C.readSegments(saved);
    if (!C.segFor(segs, index)) throw new Error(`LED ${index} is in no segment.`);
    try {
      await conn.send(C.msgAll(segs, [0, 0, 0], opts.bri));
      await conn.send(C.msgStep(segs, null, index, opts.color));
      await sleep(ms || 2000);
    } finally { await conn.send(restoreMsg(saved)); }
  }

  root.LM = root.LM || {};
  root.LM.wled = { connect, runSequence, testLed, restoreMsg, cleanHost };
})(window);
