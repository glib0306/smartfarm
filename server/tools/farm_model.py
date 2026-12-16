"""Builds the 3D farm model from the bird's-eye photo: python server/tools/farm_model.py

Reads server/frontend/public/images/farm-aerial.jpg and the traced outlines of the database (fields and land features,
through the mysql client; set MYSQL to its path, default the XAMPP one) and writes
server/frontend/public/images/farm-model.json with what the photo shows:

  terrain  a height grid: wooded ground rises into gentle hills, fields, water, roads and buildings stay level
  trees    one tree per crown position in the woods, coloured from the photo under it
  houses   roof blobs found in the settlements (red and light roofs), with their footprint and roof colour

Map units are photo pixels (1658 x 949, about 2 m each). The FarmMap 3D view builds the scene from this file, the
traced outlines (glasshouse, halls, silos, solar rows, pond) and the road network of /api/map.
"""
import json
import os
import random
import subprocess
import sys

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PHOTO = os.path.join(ROOT, 'server', 'frontend', 'public', 'images', 'farm-aerial.jpg')
OUT = os.path.join(ROOT, 'server', 'frontend', 'public', 'images', 'farm-model.json')
MYSQL = os.environ.get('MYSQL', 'C:/xampp/mysql/bin/mysql.exe')
W, H = 1658, 949
STEP = 8                     # terrain grid spacing (map units)
random.seed(7)


def query(sql):
    out = subprocess.check_output([MYSQL, '-uroot', 'smartfarm', '-N', '-B', '-e', sql]).decode('utf8')
    return [line.split('\t') for line in out.splitlines() if line]


def points(text):
    return [tuple(float(v) for v in p.split(',')) for p in text.split(';') if p]


def box_blur(a, r):
    """mean over a (2r+1)^2 window, edges clamped (integral image)"""
    p = np.pad(a, r + 1, mode='edge').astype(np.float64)
    c = p.cumsum(0).cumsum(1)
    k = 2 * r + 1
    s = c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]
    return (s / (k * k))[:a.shape[0], :a.shape[1]]


def raster(polys, width=0):
    im = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(im)
    for p in polys:
        if len(p) >= 3:
            d.polygon(p, fill=255, outline=255)
        if width and len(p) >= 2:
            d.line(p, fill=255, width=width)
    return np.array(im) > 0


def main():
    img = np.asarray(Image.open(PHOTO).convert('RGB').resize((W, H)), dtype=np.float64)
    r, g, b = img[..., 0], img[..., 1], img[..., 2]
    mx, mn = img.max(2), img.min(2)
    v = mx / 255.0
    s = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1), 0)
    lum = 0.3 * r + 0.59 * g + 0.11 * b

    fields = [points(x[0]) for x in query('SELECT boundary FROM fields WHERE boundary IS NOT NULL')]
    feats = [(x[0], x[1], points(x[2])) for x in query('SELECT code, kind, geometry FROM lm_map_features')]
    roads = [((float(x[0]), float(x[1])), (float(x[2]), float(x[3])), float(x[4]))
             for x in query('SELECT a.x, a.y, b.x, b.y, e.width_m FROM road_edges e JOIN road_nodes a ON a.id = e.from_node '
                            'JOIN road_nodes b ON b.id = e.to_node')]

    m_fields = raster(fields)
    m_parcels = raster([p for c, k, p in feats if k == 'parcel'])
    m_built = raster([p for c, k, p in feats if k in ('building', 'greenhouse', 'water')])
    m_settle = raster([p for c, k, p in feats if k in ('settlement', 'livestock')])
    im = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(im)
    for a, bb, w in roads:
        d.line([a, bb], fill=255, width=max(4, int(w / 2 + 4)))
    m_roads = np.array(im) > 0

    # woods: green crowns are strongly textured in every direction; crop rows are textured along one direction only
    # and meadows hardly at all (measured on the photo: woods std > 50 and anisotropy ~1.5, rows anisotropy > 2)
    texture = np.sqrt(np.maximum(box_blur(lum * lum, 9) - box_blur(lum, 9) ** 2, 0))
    pad = lambda a: np.pad(a, ((0, 1), (0, 1)), mode='edge')
    dirs = [box_blur(pad(np.abs(np.diff(lum, axis=1)))[:H, :W] if False else np.abs(np.diff(np.pad(lum, ((0, 0), (0, 1)), mode='edge'), axis=1)), 8),
            box_blur(np.abs(np.diff(np.pad(lum, ((0, 1), (0, 0)), mode='edge'), axis=0)), 8),
            box_blur(np.abs(pad(lum)[1:, 1:] - lum), 8),
            box_blur(np.abs(pad(lum)[1:, :-1][:, :W] - np.pad(lum, ((0, 0), (1, 0)), mode='edge')[:, :W]), 8)]
    dmax = np.maximum.reduce(dirs)
    dmin = np.maximum(np.minimum.reduce(dirs), 1e-3)
    aniso = dmax / dmin
    green = (g > r * 1.04) & (g > b * 1.15)
    wood_px = green & (v < 0.62) & (texture > 40) & (aniso < 1.9)
    wood = box_blur(wood_px.astype(float), 5)
    keep_out = m_fields | m_parcels | m_built | m_roads
    wood = np.where(keep_out, 0, wood)

    # trees: a jittered grid, one crown where the woods are dense; colour from the photo around it
    trees = []
    sp = 9
    for gy in range(0, H, sp):
        for gx in range(0, W, sp):
            x = min(W - 1, gx + random.uniform(0, sp))
            y = min(H - 1, gy + random.uniform(0, sp))
            xi, yi = int(x), int(y)
            dens = wood[yi, xi]
            if dens < 0.5 or (m_settle[yi, xi] and dens < 0.75):
                continue
            y0, y1, x0, x1 = max(0, yi - 3), min(H, yi + 4), max(0, xi - 3), min(W, xi + 4)
            col = img[y0:y1, x0:x1].reshape(-1, 3).mean(0)
            col = np.clip(col * 1.08 + 6, 0, 255)
            scale = round(0.75 + 0.5 * random.random() + 0.25 * (dens - 0.5), 2)
            trees.append([round(x, 1), round(y, 1), scale, '%02x%02x%02x' % tuple(int(c) for c in col)])

    # the orchard: small trees in rows inside its traced outline
    orch = raster([p for c, k, p in feats if k == 'orchard'])
    for y in range(0, H, 7):
        for x in range(0, W, 9):
            xx = x + (4 if (y // 7) % 2 else 0)
            if xx < W and orch[y, xx] and not (m_roads[y, xx] or m_settle[y, xx] or m_built[y, xx]):
                col = np.clip(img[y, xx] * 1.1 + 8, 0, 255)
                trees.append([float(xx), float(y), 0.5, '%02x%02x%02x' % tuple(int(c) for c in col)])

    # houses: roof blobs (red or light) inside the settlements and the livestock yard
    red = (r > 150) & (g < 115) & (b < 115) & (r > g * 1.5)
    light = (v > 0.78) & (s < 0.2)
    roofs = (red | light) & m_settle & ~m_roads
    seen = np.zeros_like(roofs)
    houses = []
    ys, xs = np.nonzero(roofs)
    for y, x in zip(ys, xs):
        if seen[y, x]:
            continue
        stack = [(y, x)]
        seen[y, x] = True
        px = []
        while stack:
            cy, cx = stack.pop()
            px.append((cy, cx))
            for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                if 0 <= ny < H and 0 <= nx < W and roofs[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        if len(px) < 30:
            continue
        a = np.array(px)
        h0, w0 = a[:, 0].min(), a[:, 1].min()
        h1, w1 = a[:, 0].max(), a[:, 1].max()
        bw, bh = w1 - w0 + 1, h1 - h0 + 1
        if bw > 70 or bh > 50:          # merged blocks: split into house-sized cells
            continue
        nred = int(red[a[:, 0], a[:, 1]].sum())
        houses.append([round(float(w0 + w1) / 2, 1), round(float(h0 + h1) / 2, 1), int(max(6, min(26, bw))), int(max(5, min(18, bh * 0.8))),
                       'r' if nred > len(px) * 0.35 else 'w'])

    # terrain: the woods swell into low hills; level ground under fields, parcels, roads, buildings and settlements
    hill = box_blur(box_blur(wood, 12), 12)
    level = box_blur((keep_out | m_settle).astype(float), 10)
    height = np.clip(hill * 16 * (1 - np.clip(level * 1.6, 0, 1)), 0, 14)
    water = raster([p for c, k, p in feats if k == 'water'])
    height = np.where(box_blur(water.astype(float), 4) > 0.2, -2.0, height)
    gw, gh = W // STEP + 1, H // STEP + 1
    grid = [round(float(height[min(H - 1, j * STEP), min(W - 1, i * STEP)]), 1) for j in range(gh) for i in range(gw)]

    model = {'version': 1, 'source': 'farm-aerial.jpg', 'width': W, 'height': H,
             'terrain': {'step': STEP, 'cols': gw, 'rows': gh, 'h': grid},
             'trees': trees, 'houses': houses}
    with open(OUT, 'w') as f:
        json.dump(model, f, separators=(',', ':'))
    print('trees %d, houses %d, terrain %dx%d, %d KB' % (len(trees), len(houses), gw, gh, os.path.getsize(OUT) // 1024))


if __name__ == '__main__':
    sys.exit(main())
