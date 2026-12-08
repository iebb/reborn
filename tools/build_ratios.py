"""Recomputes each choice's local GDP ratio in data/units.json from the files already in data/, with no caps.

ratio = the choice's GDP per person (people-weighted over its cells) / the same for its whole country.
Inputs: data/units.webp (which choice each 0.1° cell belongs to), data/pop.webp (people per cell), data/units.json,
and the 0.1° GDP grid made by tools/build_gdp_grid.py.
Needs numpy and Pillow.   Usage: python3 tools/build_ratios.py <gdp01.npy>
"""
import json
import os
import sys

import numpy as np
from PIL import Image

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')


def read24(name):
    a = np.asarray(Image.open(os.path.join(root, 'data', name)).convert('RGB')).astype(np.int64)
    return (a[..., 0] << 16) | (a[..., 1] << 8) | a[..., 2]


path = os.path.join(root, 'data/units.json')
meta = json.load(open(path, encoding='utf8'))
unit, gdp = read24('units.webp'), np.load(sys.argv[1])
pop = np.expm1((read24('pop.webp') >> 8) / meta['popLog'])  # log-scale people per cell (see build_geo.py)
records = meta['units']
w = np.where((gdp > 0) & (unit > 0), pop, 0)  # people in cells that have a GDP value
nu = len(records) + 1
u_w = np.bincount(unit.ravel(), weights=w.ravel(), minlength=nu)
u_g = np.bincount(unit.ravel(), weights=(w * gdp).ravel(), minlength=nu)
u_p = np.bincount(unit.ravel(), weights=pop.ravel(), minlength=nu)
c_w, c_g = {}, {}
for k, rec in enumerate(records):
    c_w[rec[2]] = c_w.get(rec[2], 0) + u_w[k + 1]
    c_g[rec[2]] = c_g.get(rec[2], 0) + u_g[k + 1]
n = 0
top = []
for k, rec in enumerate(records):
    del rec[8:]
    if rec[0] is None or u_w[k + 1] < 0.5 * max(u_p[k + 1], 1) or c_w[rec[2]] <= 0 or u_w[k + 1] <= 0:
        continue  # whole-country choice, or too little coverage to trust
    ratio = round(float((u_g[k + 1] / u_w[k + 1]) / (c_g[rec[2]] / c_w[rec[2]])), 3)
    if ratio != 1:
        rec.append(ratio)
        n += 1
        top.append((ratio, rec[0], rec[2], rec[3]))
json.dump(meta, open(path, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
top.sort(reverse=True)
print(n, 'choices have a ratio;', sum(1 for t in top if t[0] > 2), 'above 2x,', sum(1 for t in top if t[0] > 5), 'above 5x')
print('highest:', top[:10]); print('lowest:', top[-5:])
