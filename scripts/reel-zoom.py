"""Makes one shot of the Reel: it opens on the whole window, zooms into the part the shot is about, and zooms back out at its end.
python scripts/reel-zoom.py <shot.json> <box width> <box height> <out.mp4>
The shot's json has its frames as [path, ms] and the crop and window in CSS pixels. The pictures are at twice that.
"""
import json, math, subprocess, sys
from PIL import Image

shot, BW, BH, out = json.load(open(sys.argv[1])), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
FPS, BG, SCALE = 30, (0x14, 0x21, 0x2a), 2
frames, win = shot['frames'], shot['window']
t0, aspect = frames[0][1], BW / BH
length = (frames[-1][1] - t0) / 1000 + 0.1
# how long it shows the whole window first, how long the zoom takes, and how long it takes to zoom back out
WHOLE, IN, OUT = shot.get('whole', 0.9), 1.2, 0.6


def fitted(r):
    """The rect grown to the box's shape around its middle, so the zoom never stretches the picture."""
    x, y, w, h = r['x'], r['y'], r['w'], r['h']
    if w / h < aspect: nw, nh = h * aspect, h
    else: nw, nh = w, w / aspect
    return [x + w / 2 - nw / 2, y + h / 2 - nh / 2, nw, nh]


whole = fitted({'x': 0, 'y': 0, 'w': win['w'], 'h': win['h']})
near = fitted(shot['crop'])
# a crop the shape of the box that stays in the window where it can
if near[2] <= win['w']: near[0] = min(max(near[0], 0), win['w'] - near[2])
if near[3] <= win['h']: near[1] = min(max(near[1], 0), win['h'] - near[3])
zooms = shot.get('zoom', True)
ease = lambda u: 0.5 - math.cos(math.pi * min(max(u, 0), 1)) / 2


def placed(crop):
    """A crop the shape of the box that stays in the window where it can."""
    r = fitted(crop)
    if r[2] <= win['w']: r[0] = min(max(r[0], 0), win['w'] - r[2])
    if r[3] <= win['h']: r[1] = min(max(r[1], 0), win['h'] - r[3])
    return r


# where the camera goes and when, as the script moved it. With none, it stays on the whole window
keys = [(k['t'] / 1000, placed(k['crop']) if k['crop'] else whole) for k in shot.get('keys', [])]


def at(t):
    if not zooms: return near
    was = whole
    for i, (kt, to) in enumerate(keys):
        if t < kt: break
        u = ease((t - kt) / IN)
        was = [a + (b - a) * u for a, b in zip(was, to)]
    return was


ff = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{BW}x{BH}', '-r', str(FPS), '-i', '-',
                       '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', out], stdin=subprocess.PIPE)
i, cache = 0, {}
for k in range(math.ceil(length * FPS)):
    t = k / FPS
    while i + 1 < len(frames) and (frames[i + 1][1] - t0) / 1000 <= t: i += 1
    if frames[i][0] not in cache: cache.clear(); cache[frames[i][0]] = Image.open(frames[i][0]).convert('RGB')
    im = cache[frames[i][0]]
    x, y, w, h = [v * SCALE for v in at(t)]
    # what lies outside the window shows as the app's own background
    part = Image.new('RGB', (max(1, round(w)), max(1, round(h))), BG)
    sx, sy = max(0, round(x)), max(0, round(y))
    ex, ey = min(im.width, round(x + w)), min(im.height, round(y + h))
    if ex > sx and ey > sy: part.paste(im.crop((sx, sy, ex, ey)), (sx - round(x), sy - round(y)))
    ff.stdin.write(part.resize((BW, BH), Image.LANCZOS).tobytes())
ff.stdin.close()
sys.exit(ff.wait())
