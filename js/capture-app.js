/* EasyLEDMap 3D capture: application. */
(function () {
  'use strict';
  const { capture: C, wled: WL, video3d: V, walk3d: WK } = window.LM;
  const $ = id => document.getElementById(id);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in (attrs || {})) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v; else if (k === 'checked') el.checked = !!v;
      else if (k === 'style') el.style.cssText = v; else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
    return el;
  }
  const KEY = 'easyledmap3d.project';
  let _id = 0; const uid = p => p + Date.now().toString(36).slice(-5) + (++_id).toString(36);

  /* ------------------------------------------------------------------ model */
  function newWalk(n) { return { id: uid('v'), kind: 'walk', name: 'Walk-around ' + n, pattern: null, video: null, work: null, walk: null, keys: [], warnings: [] }; }
  function newView(n) { return { id: uid('v'), kind: 'tripod', name: 'View ' + n, log: null, video: null, work: null, flashes: null, rate: 1, drift: null, dets: null, over: {}, bg: null, warnings: [] }; }
  function newSession(n) { return { id: uid('s'), name: 'Session ' + n, views: [newView(1)] }; }
  function newProject() {
    return { format: 'easyledmap-3d', version: 1, name: 'Untitled capture', wled: { host: '' }, seq: { count: 200, period: 300, bri: 64, color: '#ffffff' }, walk: { period: 200 }, minConf: 0.3, sessions: [newSession(1)] };
  }
  const S = { keyIdx: 0, project: newProject(), view: null, images: new Map(), files: new Map(), cam: { x: 0, y: 0, z: 1 }, hover: null, busy: null, abort: null, conn: null, info: null, connWarn: [] };
  window.LM.captureApp = { S };

  const allViews = () => S.project.sessions.flatMap(s => s.views.map(v => ({ s, v })));
  const curView = () => { const f = allViews().find(e => e.v.id === S.view); return f ? f.v : null; };
  const sessionOf = v => S.project.sessions.find(s => s.views.includes(v));
  const hexToRgb = x => { const m = /^#?([0-9a-f]{6})$/i.exec(x || ''); const n = m ? parseInt(m[1], 16) : 0xffffff; return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
  const seqOpts = () => { const q = S.project.seq; return { count: Math.max(1, q.count | 0), period: Math.max(100, +q.period || 300), bri: Math.max(1, Math.min(255, q.bri | 0)), color: hexToRgb(q.color) }; };
  const isOk = (v, d) => { if (!d) return false; if (d.walk) return true; const o = v.over && v.over[d.i]; if (o != null) return o; return !d.noFrames && d.conf >= S.project.minConf; };
  function ranges(list) {
    const out = []; let a = null, b = null;
    for (const i of list) { if (a == null) { a = b = i; continue; } if (i === b + 1) { b = i; continue; } out.push(a === b ? '' + a : a + '-' + b); a = b = i; }
    if (a != null) out.push(a === b ? '' + a : a + '-' + b);
    return out.join(', ');
  }
  function viewStats(v) {
    if (v.kind === 'walk') {
      if (!v.walk) return null;
      const got = new Set(v.walk.perId.map(p => p[0])), total = v.walk.count, missing = [];
      for (let i = 0; i < total; i++) if (!got.has(i)) missing.push(i);
      return { found: got.size, total, missing };
    }
    if (!v.dets) return null;
    const found = v.dets.filter(d => isOk(v, d)), missing = v.dets.filter(d => !isOk(v, d)).map(d => d.i);
    return { found: found.length, total: v.dets.length, missing };
  }

  /* ------------------------------------------------------------- saving */
  let saveT = 0;
  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      try { localStorage.setItem(KEY, JSON.stringify(S.project)); $('saveState').textContent = 'Saved in this browser'; }
      catch (e) { $('saveState').textContent = 'Not saved in this browser (too large). Use Save project.'; }
    }, 300);
  }
  function load(p) {
    if (!p || p.format !== 'easyledmap-3d') throw new Error('Not an EasyLEDMap 3D capture project.');
    const base = newProject();
    S.project = Object.assign(base, p, { wled: Object.assign(base.wled, p.wled), seq: Object.assign(base.seq, p.seq), walk: Object.assign(base.walk, p.walk) });
    if (!S.project.sessions.length) S.project.sessions.push(newSession(1));
    S.images.clear(); S.files.clear();
    S.view = allViews()[0].v.id;
    renderAll(); fit();
  }
  function download(name, text, type) {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: type || 'application/json' })), download: name });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const fileSafe = s => (s || 'capture').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'capture';

  let toastT = 0;
  function toast(msg, ms) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms || 4000); }

  /* ------------------------------------------------------------- setup */
  function bindSetup() {
    const q = S.project.seq;
    $('fHost').value = S.project.wled.host || '';
    $('fCount').value = q.count; $('fPeriod').value = q.period; $('fBri').value = q.bri; $('fColor').value = q.color;
    $('projectName').value = S.project.name;
    $('minConf').value = Math.round(S.project.minConf * 100); $('minConfOut').textContent = S.project.minConf.toFixed(2);
    renderRunLength(); renderConn();
  }
  function renderRunLength() {
    const sch = C.schedule(seqOpts());
    $('runLength').textContent = `${sch.opts.count} LEDs at ${sch.opts.period} ms: about ${Math.round(sch.total / 1000)} s per view.`;
  }
  function renderConn() {
    const box = $('connWarn'); box.replaceChildren();
    for (const w of S.connWarn) box.append(h('div', { class: 'note warn', text: w }));
    if (location.protocol === 'https:') box.append(h('div', { class: 'note warn', text: 'This copy is on an https page, so the browser will not let it talk to WLED. Video import works here. To run a capture, open dist/easyledmap-3d.html from your computer, or run the tool from a local server.' }));
  }
  ['fCount', 'fPeriod', 'fBri'].forEach(id => $(id).addEventListener('change', () => {
    const q = S.project.seq; q.count = Math.max(1, +$('fCount').value | 0); q.period = Math.max(150, +$('fPeriod').value | 0); q.bri = Math.max(1, Math.min(255, +$('fBri').value | 0));
    bindSetup(); save();
  }));
  $('fColor').addEventListener('input', () => { S.project.seq.color = $('fColor').value; save(); });
  $('fHost').addEventListener('change', () => { S.project.wled.host = WL.cleanHost($('fHost').value); $('fHost').value = S.project.wled.host; S.conn = null; save(); });
  $('projectName').addEventListener('change', () => { S.project.name = $('projectName').value.trim() || 'Untitled capture'; save(); });

  function conn() {
    const host = WL.cleanHost($('fHost').value);
    if (!host) throw new Error('Enter the WLED address first.');
    if (!S.conn || S.conn.host !== host) S.conn = WL.connect(host);
    return S.conn;
  }
  function explain(e) {
    if (e && e.name === 'AbortError') return 'Stopped.';
    if (e instanceof TypeError) return 'Could not reach WLED. Check the address and that this computer is on the same network. If Chrome asked about devices on your local network, allow it.';
    return (e && e.message) || String(e);
  }
  $('btnConnect').addEventListener('click', async () => {
    $('connState').textContent = 'Checking...';
    try {
      const c = conn(), info = await c.info(), state = await c.state();
      const { warnings } = C.readSegments(state, seqOpts().count);
      S.info = info; S.connWarn = warnings.slice();
      const n = info.leds && info.leds.count;
      if (n && n !== seqOpts().count) S.connWarn.push(`WLED drives ${n} LEDs and the count here is ${seqOpts().count}.`);
      $('connState').textContent = `Connected: ${info.name || 'WLED'}${info.ver ? ' ' + info.ver : ''}, ${n || '?'} LEDs${c.mode === 'ws' ? ' (WebSocket)' : ''}`;
    } catch (e) { $('connState').textContent = ''; S.connWarn = [explain(e)]; }
    renderConn();
  });
  $('btnTest').addEventListener('click', async () => {
    const i = Math.max(0, +$('fTest').value | 0), b = $('btnTest');
    b.disabled = true;
    try { await WL.testLed(conn(), i, seqOpts(), 2000); } catch (e) { toast(explain(e), 6000); }
    b.disabled = false;
  });

  /* ------------------------------------------------------------ sessions */
  function renderSessions() {
    const box = $('sessionList'); box.replaceChildren();
    S.project.sessions.forEach((s, si) => {
      const views = h('div', { class: 'views' });
      for (const v of s.views) {
        const st = viewStats(v), chips = h('div', { class: 'chips' });
        if (v.kind === 'walk') chips.append(h('span', { class: 'chip', title: 'Handheld walk-around with the colour code', text: 'walk' }));
        if (v.log) chips.append(h('span', { class: 'chip ok', title: 'Capture run logged', text: 'run' }));
        if (v.video) chips.append(h('span', { class: 'chip ok', title: v.video.name, text: 'video' }));
        if (st) chips.append(h('span', { class: 'chip ' + (st.found / st.total > 0.6 ? 'ok' : 'warn'), title: `${st.found} of ${st.total} LEDs found`, text: `${st.found}/${st.total}` }));
        views.append(h('div', { class: 'vrow' + (v.id === S.view ? ' on' : ''), onclick: () => selectView(v.id) },
          h('span', { class: 'vname', text: v.name }), chips,
          h('button', { class: 'icon', title: 'Remove this view', 'aria-label': 'Remove ' + v.name, onclick: e => { e.stopPropagation(); removeView(s, v); } }, '×')));
      }
      box.append(h('div', { class: 'session' },
        h('div', { class: 'session-head' },
          h('input', { class: 'name', value: s.name, 'aria-label': 'Session name', onchange: e => { s.name = e.target.value.trim() || 'Session ' + (si + 1); save(); renderViewBar(); } }),
          S.project.sessions.length > 1 ? h('button', { class: 'icon', title: 'Remove this session', onclick: () => removeSession(s) }, '×') : null),
        views,
        h('div', { class: 'btnrow add-view' },
          h('button', { class: 'btn tiny', title: 'One LED at a time, camera on a tripod', onclick: () => { const v = newView(s.views.filter(x => x.kind !== 'walk').length + 1); s.views.push(v); selectView(v.id); save(); } }, 'Add tripod view'),
          h('button', { class: 'btn tiny', title: 'All LEDs play a colour code while you walk round with the camera', onclick: () => { const v = newWalk(s.views.filter(x => x.kind === 'walk').length + 1); s.views.push(v); selectView(v.id); save(); } }, 'Add walk-around'))));
    });
  }
  function removeView(s, v) {
    if ((v.log || v.dets) && !confirm(`Remove ${v.name} and its capture?`)) return;
    s.views.splice(s.views.indexOf(v), 1);
    if (!s.views.length) s.views.push(newView(1));
    if (S.view === v.id) S.view = s.views[0].id;
    renderAll(); fit(); save();
  }
  function removeSession(s) {
    if (s.views.some(v => v.log || v.dets) && !confirm(`Remove ${s.name} and all its views?`)) return;
    S.project.sessions.splice(S.project.sessions.indexOf(s), 1);
    S.view = allViews()[0].v.id; renderAll(); fit(); save();
  }
  $('btnAddSession').addEventListener('click', () => { const s = newSession(S.project.sessions.length + 1); S.project.sessions.push(s); S.view = s.views[0].id; renderAll(); fit(); save(); });
  function selectView(id) { S.view = id; S.hover = null; renderAll(); fit(); }

  /* ----------------------------------------------------------- this view */
  function renderViewBar() {
    const v = curView(), s = v && sessionOf(v), bar = $('viewBar'); bar.replaceChildren();
    if (!v) return;
    $('minConf').parentElement.hidden = v.kind === 'walk';
    const st = viewStats(v);
    bar.append(h('b', { text: `${s.name} / ${v.name}` }));
    if (v.kind === 'walk' && st) {
      const n = v.keys.length, k = v.keys[S.keyIdx];
      const go = d => { S.keyIdx = Math.max(0, Math.min(n - 1, S.keyIdx + d)); renderViewBar(); draw(); };
      bar.append(h('span', { class: 'fine', text: `${st.found} of ${st.total} LEDs identified.` }),
        h('span', { class: 'keynav' }, h('button', { class: 'btn tiny', disabled: S.keyIdx <= 0, onclick: () => go(-1), 'aria-label': 'Previous still' }, '\u2039'),
          h('span', { text: `Still ${S.keyIdx + 1} of ${n}${k ? `, ${k.t.toFixed(1)} s` : ''}` }),
          h('button', { class: 'btn tiny', disabled: S.keyIdx >= n - 1, onclick: () => go(1), 'aria-label': 'Next still' }, '\u203a')));
    } else if (st) bar.append(h('span', { class: 'fine', text: `${st.found} of ${st.total} LEDs found. Click a mark to drop or keep it.` }));
    else if (v.log) bar.append(h('span', { class: 'fine', text: 'Captured. Attach the video next.' }));
  }
  function renderView() {
    const v = curView(), f = $('viewForm'); f.replaceChildren();
    if (!v) return;
    if (v.kind === 'walk') return renderWalk(v, f);
    f.append(h('label', {}, 'Name', h('input', { value: v.name, onchange: e => { v.name = e.target.value.trim() || v.name; renderSessions(); renderViewBar(); save(); } })));

    // 1. Capture
    f.append(h('div', { class: 'step-title', text: '1. Capture' }));
    if (v.log) {
      const d = new Date(v.log.at);
      f.append(h('p', { class: 'note', text: `Run at ${d.toLocaleString()}: ${v.log.opts.count} LEDs, ${v.log.opts.period} ms each${v.log.transport === 'ws' ? ', over WebSocket' : ''}.` }));
      if (v.log.late) f.append(h('p', { class: 'note warn', text: `${v.log.late} steps were late because WLED was slow to answer. The log has the real times, so decoding allows for it.` }));
      for (const w of v.log.warnings || []) f.append(h('p', { class: 'note warn', text: w }));
    } else f.append(h('p', { class: 'note', text: 'Start recording on the phone, then press Run. You get 5 seconds before the first flash.' }));
    f.append(h('div', { class: 'btnrow' }, h('button', { class: 'btn ' + (v.log ? '' : 'primary'), disabled: !!S.busy, onclick: () => runCapture(v) }, v.log ? 'Run again' : 'Run capture')));

    // 2. Video
    f.append(h('div', { class: 'step-title', text: '2. Video' }));
    if (v.video) f.append(h('p', { class: 'note', text: `${v.video.name}, ${v.video.w} x ${v.video.h}, ${v.video.duration.toFixed(1)} s` }));
    if (!v.log) f.append(h('p', { class: 'note', text: 'No run logged for this view. A video is read on the plain schedule from the settings on the left, so they must match the run.' }));
    const row = h('div', { class: 'btnrow' },
      h('button', { class: 'btn ' + (v.log && !v.video ? 'primary' : ''), disabled: !!S.busy, onclick: () => { S.pickFor = v.id; $('fileVideo').value = ''; $('fileVideo').click(); } }, v.video ? 'Replace video' : 'Attach video'));
    if (S.files.has(v.id) && !S.busy) row.append(h('button', { class: 'btn', onclick: () => decode(v, S.files.get(v.id)) }, 'Read again'));
    f.append(row);
    if (S.busy && S.busy.view === v.id && S.busy.kind === 'decode') {
      f.append(h('div', { class: 'meter' }, h('i', { id: 'decMeter', style: `width:${Math.round(S.busy.frac * 100)}%` })));
      f.append(h('p', { class: 'fine', id: 'decText', text: S.busy.text || '' }));
      f.append(h('button', { class: 'btn tiny', onclick: () => S.abort && S.abort.abort() }, 'Stop'));
    }

    // 3. Result
    const st = viewStats(v);
    if (st) {
      f.append(h('div', { class: 'step-title', text: '3. LEDs found' }));
      const dl = h('dl', { class: 'stat' });
      const add = (k, val) => dl.append(h('dt', { text: k }), h('dd', { text: val }));
      add('Found', `${st.found} of ${st.total}`);
      add('Picture', `${v.work.w} x ${v.work.h}`);
      if (v.drift != null) add('Timing', `${v.drift >= 0 ? '+' : ''}${v.drift} ms at the closing flash`);
      const ov = Object.keys(v.over || {}).length; if (ov) add('Changed by hand', String(ov));
      f.append(dl);
      for (const w of v.warnings || []) f.append(h('p', { class: 'note warn', text: w }));
      if (st.missing.length) f.append(h('div', { class: 'fine', text: 'Missing in this view:' }), h('div', { class: 'missing', text: ranges(st.missing) }));
      if (ov) f.append(h('button', { class: 'btn tiny', onclick: () => { v.over = {}; changed(); } }, 'Undo hand changes'));
    }
  }

  /* ------------------------------------------------------------- capture */
  function renderWalk(v, f) {
    f.append(h('label', {}, 'Name', h('input', { value: v.name, onchange: e => { v.name = e.target.value.trim() || v.name; renderSessions(); renderViewBar(); save(); } })));
    f.append(h('div', { class: 'step-title', text: '1. Play the colour code' }));
    f.append(h('p', { class: 'note', text: 'Every LED repeats its own number in red, green and blue, with a white flash at the start of each round. It plays until you stop it. Lock exposure low enough that each LED is a small coloured dot.' }));
    f.append(h('label', {}, 'Time per colour', h('span', { class: 'unit', 'data-u': 'ms' }, h('input', { type: 'number', min: 100, max: 1000, step: 10, value: S.project.walk.period, onchange: e => { S.project.walk.period = Math.max(100, +e.target.value | 0); renderView(); save(); } }))));
    const code = window.LM.coded.makeCode(seqOpts().count);
    f.append(h('p', { class: 'fine', text: `${code.slots} colours a round, so each LED shows its number every ${(code.slots * S.project.walk.period / 1000).toFixed(1)} s. Walk slowly: an LED must stay in view for a whole round to be read.` }));
    if (v.pattern) {
      f.append(h('p', { class: 'note', text: `Played ${new Date(v.pattern.at).toLocaleString()} for ${v.pattern.seconds.toFixed(0)} s at ${v.pattern.rate.toFixed(1)} colours a second${v.pattern.sendMs ? `; WLED took about ${v.pattern.sendMs} ms per update` : ''}.` }));
      // A 30 fps camera needs about 4 frames of each colour to read it reliably.
      if (1000 / v.pattern.rate < 130) f.append(h('p', { class: 'note warn', text: `Each colour showed for about ${Math.round(1000 / v.pattern.rate)} ms, which is under 4 frames of 30 fps video. Use 200 ms per colour, or film at 60 fps.` }));
    }
    f.append(h('div', { class: 'btnrow' }, h('button', { class: 'btn ' + (v.walk ? '' : 'primary'), disabled: !!S.busy, onclick: () => playPattern(v) }, 'Play pattern')));
    f.append(h('div', { class: 'step-title', text: '2. Video' }));
    if (v.video) f.append(h('p', { class: 'note', text: `${v.video.name}, ${v.video.w} x ${v.video.h}, ${v.video.duration.toFixed(1)} s${v.video.fps ? `, ${v.video.fps.toFixed(0)} fps` : ''}` }));
    f.append(h('p', { class: 'fine', text: 'Reading plays the video at half speed so no frame is missed. Keep this tab visible.' }));
    const row = h('div', { class: 'btnrow' }, h('button', { class: 'btn ' + (!v.walk ? 'primary' : ''), disabled: !!S.busy, onclick: () => { S.pickFor = v.id; $('fileVideo').value = ''; $('fileVideo').click(); } }, v.video ? 'Replace video' : 'Attach video'));
    if (S.files.has(v.id) && !S.busy) row.append(h('button', { class: 'btn', onclick: () => decodeWalkView(v, S.files.get(v.id)) }, 'Read again'));
    f.append(row);
    if (S.busy && S.busy.view === v.id && S.busy.kind === 'decode') {
      f.append(h('div', { class: 'meter' }, h('i', { id: 'decMeter', style: `width:${Math.round(S.busy.frac * 100)}%` })));
      f.append(h('p', { class: 'fine', id: 'decText', text: S.busy.text || '' }));
      f.append(h('button', { class: 'btn tiny', onclick: () => S.abort && S.abort.abort() }, 'Stop'));
    }
    const st = viewStats(v);
    if (st) {
      const w = v.walk;
      f.append(h('div', { class: 'step-title', text: '3. LEDs identified' }));
      const dl = h('dl', { class: 'stat' }), add = (k, val) => dl.append(h('dt', { text: k }), h('dd', { text: val }));
      add('Identified', `${st.found} of ${st.total}`);
      add('Sightings', `${w.obs.length.toLocaleString()} across ${v.video.frames} frames`);
      add('Rounds found', String(w.stats.cycles));
      add('Codes read', `${w.stats.codesRead.toLocaleString()} (${w.stats.codesFailed} failed the check)`);
      add('Frames a colour', String(w.stats.slotFrames));
      add('Spots a frame', String(w.stats.blobsPerFrame));
      if (v.video.skipped) add('Frames skipped', String(v.video.skipped));
      f.append(dl);
      for (const x of v.warnings || []) f.append(h('p', { class: 'note warn', text: x }));
      if (st.missing.length) f.append(h('div', { class: 'fine', text: 'Never identified:' }), h('div', { class: 'missing', text: ranges(st.missing) }));
      const few = w.perId.filter(p => p[1] < 30).map(p => p[0]);
      if (few.length) f.append(h('div', { class: 'fine', text: 'Seen in fewer than 30 frames:' }), h('div', { class: 'missing', text: ranges(few) }));
    }
  }
  async function playPattern(v) {
    if (S.busy) return;
    let c; try { c = conn(); } catch (e) { toast(explain(e)); return; }
    const ov = $('runOverlay'), big = $('runBig'), text = $('runText'), meter = $('runMeter');
    const ac = new AbortController(); S.abort = ac; S.busy = { view: v.id, kind: 'run' };
    ov.hidden = false; meter.parentElement.hidden = true; big.textContent = '0'; text.textContent = 'Starting the pattern';
    renderView();
    try {
      const count = seqOpts().count;
      const r = await WL.runPattern(c, count, { period: S.project.walk.period, bri: seqOpts().bri }, {
        signal: ac.signal,
        onSlot: p => {
          big.textContent = Math.floor(p.seconds) + ' s';
          const slow = p.slots > 10 && 1000 / p.rate > S.project.walk.period * 1.25;
          text.textContent = `Playing the code, ${p.rate.toFixed(1)} colours a second. WLED takes about ${Math.round(p.sendMs)} ms per update.` +
            (slow ? ` That is slower than the ${S.project.walk.period} ms asked for, so colours are held longer. That is fine; a longer time per colour would make it steady.` : '') +
            ' Record and walk slowly round the object, then press Stop.';
        }
      });
      v.pattern = { at: new Date().toISOString(), count, period: r.period, slots: r.slots, seconds: r.seconds, rate: r.rate, late: r.late, sendMs: Math.round(r.sendMs), warnings: r.warnings };
      toast('Pattern stopped and WLED put back. Attach the video next.', 6000);
    } catch (e) { toast(explain(e), 6000); }
    ov.hidden = true; meter.parentElement.hidden = false; S.busy = null; S.abort = null; changed();
  }
  async function decodeWalkView(v, file) {
    if (S.busy) return;
    const count = v.pattern ? v.pattern.count : seqOpts().count;
    const ac = new AbortController(); S.abort = ac; S.busy = { view: v.id, kind: 'decode', frac: 0, text: 'Opening the video' };
    renderView();
    let lastPaint = 0;
    try {
      const r = await WK.decodeWalk(file, count, {
        signal: ac.signal,
        onProgress: (stage, frac, text) => {
          S.busy.frac = frac; S.busy.text = text;
          const now = performance.now(); if (now - lastPaint < 120) return; lastPaint = now;
          const m = $('decMeter'), t = $('decText'); if (m) m.style.width = Math.round(frac * 100) + '%'; if (t) t.textContent = text;
        }
      });
      Object.assign(v, { video: r.video, work: r.work, keys: r.keys, warnings: r.warnings, walk: { count, obs: r.obs, perId: r.perId, stats: r.stats, colors: r.colors } });
      S.keyIdx = Math.floor(r.keys.length / 2); S.images.clear();
      const st = viewStats(v); toast(`${st.found} of ${st.total} LEDs identified in ${v.name}.`);
    } catch (e) { toast(explain(e), 8000); }
    S.busy = null; S.abort = null; changed(); fit();
  }

  async function runCapture(v) {
    if (S.busy) return;
    if (v.dets && !confirm('Running again replaces this view’s capture and its LEDs. Go ahead?')) return;
    let c;
    try { c = conn(); } catch (e) { toast(explain(e)); return; }
    const opts = seqOpts(), ov = $('runOverlay'), big = $('runBig'), text = $('runText'), meter = $('runMeter');
    const ac = new AbortController(); S.abort = ac; S.busy = { view: v.id, kind: 'run' };
    ov.hidden = false; renderView();
    try {
      const state = await c.state(), { warnings } = C.readSegments(state, opts.count);
      if (warnings.length && !confirm('WLED is set up in a way that changes the LED order:\n\n' + warnings.join('\n') + '\n\nRun anyway?')) throw new DOMException('Stopped', 'AbortError');
      for (let s = 5; s > 0; s--) {
        big.textContent = s; text.textContent = 'Start recording now. Keep the phone still until the closing flash.'; meter.style.width = '0%';
        await new Promise((res, rej) => { const t = setTimeout(res, 1000); ac.signal.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Stopped', 'AbortError')); }, { once: true }); });
      }
      const log = await WL.runSequence(c, opts, {
        signal: ac.signal,
        onEvent: (ev, k, n) => {
          meter.style.width = ((k + 1) / n * 100).toFixed(1) + '%';
          if (ev.k === 'led') { big.textContent = ev.i; text.textContent = `LED ${ev.i + 1} of ${opts.count}`; }
          else if (ev.k === 'flash') { big.textContent = '★'; text.textContent = 'Flash'; }
          else { big.textContent = '·'; text.textContent = k > 3 ? 'Nearly done. Keep recording.' : 'Dark'; }
        }
      });
      Object.assign(v, { log, video: null, work: null, flashes: null, dets: null, over: {}, bg: null, warnings: [], drift: null });
      S.images.delete(v.id); S.files.delete(v.id);
      toast('Done. Stop recording, then attach the video to this view.', 6000);
    } catch (e) { toast(explain(e), 6000); }
    ov.hidden = true; S.busy = null; S.abort = null; changed();
  }
  $('btnStopRun').addEventListener('click', () => S.abort && S.abort.abort());

  /* -------------------------------------------------------------- decode */
  $('fileVideo').addEventListener('change', () => {
    const file = $('fileVideo').files[0], v = allViews().map(e => e.v).find(x => x.id === S.pickFor);
    if (file && v) { S.files.set(v.id, file); if (v.kind === 'walk') decodeWalkView(v, file); else decode(v, file); }
  });
  async function decode(v, file) {
    if (S.busy) return;
    const events = v.log ? v.log.events : C.schedule(seqOpts()).events;
    const ac = new AbortController(); S.abort = ac; S.busy = { view: v.id, kind: 'decode', frac: 0, text: 'Opening the video' };
    renderView();
    let lastPaint = 0;
    try {
      const r = await V.decodeView(file, events, {
        signal: ac.signal, minConf: S.project.minConf,
        onProgress: (stage, frac, text) => {
          S.busy.frac = stage === 'scan' ? frac * 0.25 : 0.25 + frac * 0.75; S.busy.text = text;
          const now = performance.now(); if (now - lastPaint < 120) return; lastPaint = now;
          const m = $('decMeter'), t = $('decText'); if (m) m.style.width = Math.round(S.busy.frac * 100) + '%'; if (t) t.textContent = text;
        }
      });
      Object.assign(v, { video: r.video, work: r.work, flashes: r.flashes, rate: r.rate, drift: r.drift, dets: r.dets, bg: r.bg, warnings: r.warnings, over: {} });
      S.images.delete(v.id);
      const st = viewStats(v); toast(`${st.found} of ${st.total} LEDs found in ${v.name}.`);
    } catch (e) { toast(explain(e), 8000); }
    S.busy = null; S.abort = null; changed(); fit();
  }

  /* --------------------------------------------------------------- canvas */
  const cv = $('canvas'), ctx = cv.getContext('2d');
  let dpr = 1, drawQ = false;
  function resize() { const r = cv.getBoundingClientRect(); dpr = window.devicePixelRatio || 1; cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr); draw(); }
  function img(v) {
    const key = v && v.kind === 'walk' ? v.keys[S.keyIdx] : null, src = v && (v.kind === 'walk' ? key && key.src : v.bg);
    if (!src) return null;
    const ik = v.id + (key ? ':' + S.keyIdx : '');
    let im = S.images.get(ik);
    if (!im) { im = new Image(); im.onload = draw; im.src = src; S.images.set(ik, im); }
    return im.complete && im.naturalWidth ? im : null;
  }
  function fit() {
    const v = curView(), r = cv.getBoundingClientRect();
    if (!v || !v.work) { S.cam = { x: 0, y: 0, z: 1 }; draw(); return; }
    const z = Math.min((r.width - 40) / v.work.w, (r.height - 40) / v.work.h);
    S.cam = { z, x: v.work.w / 2 - r.width / 2 / z, y: v.work.h / 2 - r.height / 2 / z }; draw();
  }
  const toScreen = (x, y) => [(x - S.cam.x) * S.cam.z, (y - S.cam.y) * S.cam.z];
  const fromScreen = (x, y) => [x / S.cam.z + S.cam.x, y / S.cam.z + S.cam.y];
  function draw() { if (drawQ) return; drawQ = true; requestAnimationFrame(() => { drawQ = false; paint(); }); }
  /** What to draw: a tripod view's detections, or the LEDs identified in a walk-around keyframe. */
  function marks(v) {
    if (v.kind !== 'walk') return v.dets || [];
    const k = v.keys && v.keys[S.keyIdx]; if (!k || !v.walk) return [];
    return v.walk.obs.filter(o => o[0] === k.f).map(o => ({ i: o[1], x: o[2], y: o[3], conf: 1, walk: true }));
  }
  function paint() {
    const v = curView();
    $('empty').hidden = allViews().some(e => e.v.log || e.v.dets || e.v.pattern || e.v.walk) || !!(v && v.kind === 'walk');
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
    if (!v || !v.work) {
      if (v && $('empty').hidden) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#9aa6a0'; ctx.font = '15px system-ui, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(S.busy && S.busy.view === v.id && S.busy.kind === 'decode' ? 'Reading the video...' : v.kind === 'walk' ? 'Play the pattern, film a slow walk round the object, then attach the video.' : 'Attach this view’s video to see the LEDs it found.', cv.width / dpr / 2, cv.height / dpr / 2);
      }
      return;
    }
    ctx.setTransform(dpr * S.cam.z, 0, 0, dpr * S.cam.z, -S.cam.x * S.cam.z * dpr, -S.cam.y * S.cam.z * dpr);
    const im = img(v), dim = +$('photoDim').value / 100;
    if (im) { ctx.globalAlpha = dim; ctx.drawImage(im, 0, 0, v.work.w, v.work.h); ctx.globalAlpha = 1; }
    else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, v.work.w, v.work.h); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const labels = $('showLabels').checked, rad = Math.max(3, Math.min(9, 6 * Math.sqrt(S.cam.z)));
    ctx.font = '11px ui-monospace, Menlo, Consolas, monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const d of marks(v)) {
      if (d.x == null) continue;
      const ok = isOk(v, d), hand = v.over && v.over[d.i] != null;
      if (!ok && !hand && d.conf < 0.05) continue;   // nothing there: the brightest speck of noise
      const [sx, sy] = toScreen(d.x, d.y);
      ctx.lineWidth = d.i === S.hover ? 3 : 1.75;
      ctx.strokeStyle = ok ? (d.conf > 0.7 ? '#3fe0bd' : '#ffd166') : '#ff6b6b';
      ctx.beginPath(); ctx.arc(sx, sy, rad, 0, Math.PI * 2); ctx.stroke();
      if (!ok) { ctx.beginPath(); ctx.moveTo(sx - rad * 0.7, sy - rad * 0.7); ctx.lineTo(sx + rad * 0.7, sy + rad * 0.7); ctx.moveTo(sx + rad * 0.7, sy - rad * 0.7); ctx.lineTo(sx - rad * 0.7, sy + rad * 0.7); ctx.stroke(); }
      if (hand) { ctx.fillStyle = ctx.strokeStyle; ctx.fillRect(sx + rad - 1, sy - rad - 3, 4, 4); }
      if (labels && (ok || d.i === S.hover)) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; const t = String(d.i), w = ctx.measureText(t).width; ctx.fillRect(sx + rad + 2, sy - 7, w + 4, 14); ctx.fillStyle = '#fff'; ctx.fillText(t, sx + rad + 4, sy); }
    }
  }
  function detAt(sx, sy) {
    const v = curView(); if (!v) return null;
    let best = null, bd = 14 * 14;
    for (const d of marks(v)) { if (d.x == null || (d.conf < 0.05 && !(v.over && v.over[d.i] != null))) continue; const [x, y] = toScreen(d.x, d.y), dd = (x - sx) ** 2 + (y - sy) ** 2; if (dd < bd) { bd = dd; best = d; } }
    return best;
  }
  let drag = null;
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); drag = { x: e.offsetX, y: e.offsetY, cx: S.cam.x, cy: S.cam.y, moved: false }; });
  cv.addEventListener('pointermove', e => {
    if (drag) {
      const dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      if (drag.moved) { S.cam.x = drag.cx - dx / S.cam.z; S.cam.y = drag.cy - dy / S.cam.z; draw(); }
      return;
    }
    const d = detAt(e.offsetX, e.offsetY), hv = d ? d.i : null;
    if (hv !== S.hover) {
      S.hover = hv; draw();
      const v = curView();
      $('hint').replaceChildren(...(d && d.walk ? [h('span', { text: `LED ${d.i}` })] : d ? [h('span', { text: `LED ${d.i}: confidence ${d.conf.toFixed(2)}${d.ratio != null ? `, next blob ${Math.round(d.ratio * 100)}% as bright` : ''}. ${isOk(v, d) ? 'Click to drop it.' : 'Click to keep it.'}` })] : []));
    }
  });
  cv.addEventListener('pointerup', e => {
    const dr = drag; drag = null;
    if (!dr || dr.moved) return;
    const d = detAt(e.offsetX, e.offsetY), v = curView();
    if (!d || !v || d.walk) return;
    const want = !isOk(v, d);
    v.over = v.over || {};
    const auto = !d.noFrames && d.conf >= S.project.minConf;
    if (want === auto) delete v.over[d.i]; else v.over[d.i] = want;
    changed();
  });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const [wx, wy] = fromScreen(e.offsetX, e.offsetY), f = Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015));
    S.cam.z = Math.max(0.02, Math.min(40, S.cam.z * f)); S.cam.x = wx - e.offsetX / S.cam.z; S.cam.y = wy - e.offsetY / S.cam.z; draw();
  }, { passive: false });
  cv.addEventListener('pointerleave', () => { if (S.hover != null) { S.hover = null; $('hint').replaceChildren(); draw(); } });
  window.addEventListener('keydown', e => { if (e.target.closest('input,select,textarea')) return; if (e.key === 'f' || e.key === 'F') fit(); });
  $('photoDim').addEventListener('input', draw);
  $('showLabels').addEventListener('change', draw);
  $('minConf').addEventListener('input', () => { S.project.minConf = +$('minConf').value / 100; $('minConfOut').textContent = S.project.minConf.toFixed(2); changed(); });
  new ResizeObserver(resize).observe($('canvasWrap'));

  /* -------------------------------------------------------------- header */
  $('btnNew').addEventListener('click', () => { if (allViews().some(e => e.v.log || e.v.dets) && !confirm('Start a new capture project? Save this one first if you want to keep it.')) return; load(newProject()); save(); });
  $('btnSave').addEventListener('click', () => { download(fileSafe(S.project.name) + '.led3d.json', JSON.stringify(S.project)); $('saveState').textContent = 'Saved to file'; });
  $('btnOpen').addEventListener('click', () => { $('fileProject').value = ''; $('fileProject').click(); });
  $('fileProject').addEventListener('change', async () => {
    const f = $('fileProject').files[0]; if (!f) return;
    try { load(JSON.parse(await f.text())); save(); toast('Opened ' + f.name); } catch (e) { toast(explain(e), 6000); }
  });

  function renderAll() { bindSetup(); renderSessions(); renderView(); renderViewBar(); draw(); }
  function changed() { renderSessions(); renderView(); renderViewBar(); draw(); save(); }

  /* ---------------------------------------------------------------- start */
  try { if (!/[?&]fresh\b/.test(location.search)) { const p = localStorage.getItem(KEY); if (p) S.project = Object.assign(newProject(), JSON.parse(p)); } } catch (_) {}
  if (!S.project.sessions || !S.project.sessions.length) S.project = newProject();
  S.view = allViews()[0].v.id;
  renderAll(); resize(); fit();
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) navigator.serviceWorker.register('sw.js').catch(() => { /* offline install is optional */ });
  window.LM.captureApp.api = { load, fit, decode, runCapture, curView, viewStats, toScreen };
})();
