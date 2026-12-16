"""Draws a synthetic capture video for the 3D capture tests.
A cone of LEDs (a small tree) seen by a pinhole camera, run through the capture sequence with
jittered timing. Some LEDs are hidden, some have a floor reflection, the room light drifts.
Writes test/fixtures/capture_view.mp4 and capture_view.json (log and truth).
Run: python3 tools/make_capture_fixture.py"""
import json, math, os, subprocess, sys
import numpy as np

here = os.path.dirname(os.path.abspath(__file__)); out = os.path.join(here, '..', 'test', 'fixtures')
W, H, FPS = 960, 540, 30
N, PERIOD = 60, 300
rng = np.random.default_rng(3)

# The sequence, as js/capture.js schedule() makes it.
ev, t = [], 0.0
def push(k, length, i=None):
    global t
    e = {'k': k, 't': t}
    if i is not None: e['i'] = i
    ev.append(e); t += length
push('dark', 1500); push('flash', 1000); push('dark', 1000)
for i in range(N): push('led', PERIOD, i)
push('dark', 1000); push('flash', 1000); push('dark', 500)
total = t
log = [dict(e, t=round(e['t'] + 15 + rng.random() * 50, 1)) for e in ev]   # WLED acknowledges a little late
OFFSET = 1.2                                                                  # recording starts before the run

# A cone: spiral of LEDs, height 1.5 m, base radius 0.55 m, axis at the origin, ground at y = 0.
pts = []
for i in range(N):
    f = i / (N - 1); y = 0.15 + 1.3 * f; r = 0.55 * (1 - f) + 0.04; a = f * 9 * math.pi + rng.normal(0, 0.15)
    pts.append([r * math.cos(a), y, r * math.sin(a)])
pts = np.array(pts)
# Camera 3 m in front, 0.9 m up, looking at the tree, focal 700 px.
C = np.array([0.0, 0.9, 3.0]); fpx = 700.0
def project(P):
    d = P - C; x = d[:, 0]; y = -d[:, 1]; z = -d[:, 2]
    return np.stack([W / 2 + fpx * x / z, H / 2 + fpx * y / z], 1), z
uv, depth = project(pts)
hidden = {i for i in range(N) if pts[i][2] < -0.25 and rng.random() < 0.8}  # most of the back is hidden
reflect = {i: [uv[i][0] + rng.normal(0, 4), H - 18 - rng.random() * 10] for i in range(N) if i % 9 == 4 and i not in hidden}

yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
def blob(V, x, y, a, s):
    x0, x1, y0, y1 = max(0, int(x - 5 * s)), min(W, int(x + 5 * s) + 1), max(0, int(y - 5 * s)), min(H, int(y + 5 * s) + 1)
    if x1 <= x0 or y1 <= y0: return
    V[y0:y1, x0:x1] += a * np.exp(-((xx[y0:y1, x0:x1] - x) ** 2 + (yy[y0:y1, x0:x1] - y) ** 2) / (2 * s * s))
base = np.zeros((H, W, 3), np.float32)
base[:] = (14, 18, 12)
base[int(H * 0.82):, :] = (20, 16, 12)       # floor

def state(tv):
    ms = (tv - OFFSET) * 1000
    if ms < 0: return {'k': 'dark'}
    cur = log[0]
    for e in log:
        if e['t'] <= ms: cur = e
    return cur

nframes = int((OFFSET + total / 1000 + 1.0) * FPS)
procs = [subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-'] + args, stdin=subprocess.PIPE)
         for args in (['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-g', '30', os.path.join(out, 'capture_view.mp4')],)]
for k in range(nframes):
    tv = (k + 0.5) / FPS; st = state(tv)
    amb = 1 + 0.5 * tv / 30
    V = np.zeros((H, W), np.float32)
    lit = range(N) if st['k'] == 'flash' else [st['i']] if st['k'] == 'led' else []
    for i in lit:
        if i in hidden: continue
        blob(V, uv[i][0], uv[i][1], 420, 1.8); blob(V, uv[i][0], uv[i][1], 40, 6)       # hot core and bloom
        if i in reflect: blob(V, reflect[i][0], reflect[i][1], 70, 3)
    img = base * amb + V[:, :, None] * np.array([1.0, 0.78, 0.5], np.float32)
    if st['k'] == 'flash': img += np.array([30, 24, 14], np.float32)
    img += rng.normal(0, 2.0, img.shape).astype(np.float32)
    fr = np.clip(img, 0, 255).astype(np.uint8).tobytes()
    for p in procs: p.stdin.write(fr)
for p in procs: p.stdin.close(); p.wait()
json.dump({'w': W, 'h': H, 'fps': FPS, 'offset': OFFSET, 'opts': {'count': N, 'period': PERIOD}, 'log': log,
           'truth': [[round(float(a), 3), round(float(b), 3)] for a, b in uv], 'hidden': sorted(hidden), 'reflect': sorted(reflect),
           'points': [[round(float(c), 4) for c in p] for p in pts], 'camera': {'C': C.tolist(), 'f': fpx}},
          open(os.path.join(out, 'capture_view.json'), 'w'))
print('frames', nframes, 'hidden', len(hidden), 'reflections', len(reflect))
