"""Draws a synthetic handheld walk-around video for the coded capture tests.
200 LEDs in a spiral on a cone (a small tree) play the colour code from js/coded.js. A camera on
an unsteady hand walks a 110 degree arc round it. The phone sees colours the way phones do (red as
orange, blue as cyan, clipped cores), LEDs on the far side and behind "branches" are hidden, and
slot timing jitters like a browser driving WLED over WiFi.
Writes test/fixtures/walk.mp4 and walk.json (projection matrix and visibility per frame).
Run: python3 tools/make_walk_fixture.py"""
import json, math, os, subprocess
import numpy as np

here = os.path.dirname(os.path.abspath(__file__)); out = os.path.join(here, '..', 'test', 'fixtures')
W, H, FPS, SECS = 960, 540, 30, 30
N, PERIOD = 200, 200                      # LEDs, ms per slot
rng = np.random.default_rng(5)

# ---- the code, as js/coded.js makeCode/encode ----
D = 1
while 3 ** D < N: D += 1
M = 3 ** D
mult = round(M * 0.3819660113) | 1
while math.gcd(mult, M) != 1: mult += 2
def encode(i):
    v = (i * mult) % M; d = []
    for _ in range(D): d.insert(0, v % 3); v //= 3
    return d + [sum(d) % 3]
codes = np.array([encode(i) for i in range(N)])
SLOTS = D + 2
def cls(i, s):                             # class of LED i in slot s of a cycle: 0 R, 1 G, 2 B, 3 W
    return 3 if s == 0 else codes[i][s - 1]

# slot start times with jitter; the video starts part way into a cycle
nslots = int(SECS * 1000 / PERIOD) + 4
starts = np.cumsum(np.full(nslots, PERIOD, float)) - PERIOD * 3.4
starts += rng.uniform(-45, 45, nslots)
starts.sort()
def slot_at(ms):
    k = int(np.searchsorted(starts, ms, side='right')) - 1
    return k % SLOTS

# ---- the tree ----
pts, normals = [], []
for i in range(N):
    f = i / (N - 1); y = 0.12 + 1.35 * f; r = 0.6 * (1 - f) + 0.05
    a = f * 13 * 2 * math.pi + rng.normal(0, 0.12); rr = r * (0.75 + 0.25 * rng.random())
    pts.append([rr * math.cos(a), y, rr * math.sin(a)]); normals.append([math.cos(a), 0.25, math.sin(a)])
pts = np.array(pts); normals = np.array(normals) / np.linalg.norm(normals, axis=1)[:, None]
# Branches: each LED is hidden over one random range of viewing angles.
occ_c = rng.uniform(-math.pi, math.pi, N); occ_w = np.where(rng.random(N) < 0.35, rng.uniform(0.15, 0.5, N), 0)

# ---- the camera: 110 degree arc, radius 2.6 m, lens 1.0 m up, slow and a little shaky ----
f = 760.0
K = np.array([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1]])
def pose(t):
    s = t / SECS; ang = math.radians(-55 + 110 * s)
    C = np.array([2.6 * math.sin(ang), 1.0 + 0.04 * math.sin(t * 2.1), 2.6 * math.cos(ang)]) + rng.normal(0, 0.004, 3)
    target = np.array([0, 0.8, 0]) + np.array([0.03 * math.sin(t * 1.3), 0.03 * math.sin(t * 0.9), 0])
    z = target - C; z /= np.linalg.norm(z); x = np.cross(z, [0, 1, 0]); x /= np.linalg.norm(x); y = np.cross(z, x)
    R = np.stack([x, y, z]); tvec = -R @ C
    return R, tvec, C, ang

# phone colour response to pure R, G, B and white, and relative brightness
RESP = np.array([[1.0, 0.42, 0.10], [0.28, 1.0, 0.52], [0.06, 0.58, 1.0], [1.0, 0.94, 0.84]], np.float32)
GAIN = np.array([1.0, 0.9, 0.75, 1.15], np.float32)

yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
nframes = SECS * FPS
proc = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
                         '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-g', '30', os.path.join(out, 'walk.mp4')], stdin=subprocess.PIPE)
room = np.zeros((H, W, 3), np.float32); room[:] = (10, 12, 9)
room += (rng.random((H // 8 + 1, W // 8 + 1, 1)).repeat(8, 0).repeat(8, 1)[:H, :W] * 6).astype(np.float32)   # some dim texture
Ps, vis = [], []
for k in range(nframes):
    t = (k + 0.5) / FPS; R, tv, C, ang = pose(t); P = K @ np.hstack([R, tv[:, None]])
    Ps.append([round(float(v), 5) for v in P.flatten()])
    s = slot_at(t * 1000)
    img = room.copy(); bits = 0
    Xc = (R @ pts.T).T + tv
    for i in range(N):
        z = Xc[i, 2]
        if z <= 0.1: continue
        to_cam = C - pts[i]; to_cam /= np.linalg.norm(to_cam)
        if normals[i] @ to_cam < -0.15: continue                                  # far side of the tree
        view = math.atan2(to_cam[0], to_cam[2])
        if occ_w[i] and abs((view - occ_c[i] + math.pi) % (2 * math.pi) - math.pi) < occ_w[i]: continue   # behind a branch
        u = f * Xc[i, 0] / z + W / 2; v = f * Xc[i, 1] / z + H / 2
        if not (4 <= u < W - 4 and 4 <= v < H - 4): continue
        bits |= 1 << i
        c = cls(i, s); col = RESP[c] * GAIN[c]
        sc = 2.6 / z
        x0, x1, y0, y1 = int(u - 9), int(u + 10), int(v - 9), int(v + 10)
        d2 = (xx[y0:y1, x0:x1] - u) ** 2 + (yy[y0:y1, x0:x1] - v) ** 2
        g = 520 * np.exp(-d2 / (2 * (1.3 * sc) ** 2)) + 70 * np.exp(-d2 / (2 * (3.2 * sc) ** 2))
        img[y0:y1, x0:x1] += g[:, :, None] * col
    img += rng.normal(0, 1.5, img.shape).astype(np.float32)
    proc.stdin.write(np.clip(img, 0, 255).astype(np.uint8).tobytes())
    vis.append(format(bits, 'x'))
proc.stdin.close(); proc.wait()
json.dump({'w': W, 'h': H, 'fps': FPS, 'count': N, 'period': PERIOD, 'P': Ps, 'vis': vis,
           'points': [[round(float(c), 4) for c in p] for p in pts], 'f': f},
          open(os.path.join(out, 'walk.json'), 'w'), separators=(',', ':'))
print('frames', nframes, 'mean visible', round(sum(bin(int(b, 16)).count('1') for b in vis) / nframes, 1))
