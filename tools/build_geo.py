"""Builds the population-weighted landing data used by the app.

Outputs (in data/):
  units.webp  3600x1800 raster, RGB = 24-bit id of the "choice" (country / province / district) per 0.1° cell
  pop.webp    3600x1800 raster, R/G = 10-bit people per 0.1° cell on a log scale: ln(1 + people) x popLog
              (popLog in units.json; within 1.4% of the source per cell, a third of the size of exact counts)
  units.json  one record per choice: [name, parent, iso2, population, x0, y0, x1, y1]

Rules for what a choice is:
  country under 1M people            -> the whole country
  otherwise                          -> first-level subdivisions (Natural Earth admin-1)
  subdivision over 10M people        -> split again into second-level units (geoBoundaries ADM2)

Inputs (downloaded into a cache directory, not kept in the repo):
  pop01.npy       0.1° population grid, made by tools/build_pop_grid.py from GHS-POP 2025
  admin1.geojson  https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces.geojson
  adm2-XXX.geojson  fetched on demand from https://www.geoboundaries.org/api/current/gbOpen/XXX/ADM2/

Usage: python3 tools/build_geo.py <cache-dir>
"""
import json
import os
import sys
import urllib.request

import numpy as np
from PIL import Image, ImageDraw

W, H = 3600, 1800
POP_LEVELS = 1022  # 10 bits, 0 meaning nobody
SMALL_COUNTRY = 1_000_000
MAX_CHOICE = 10_000_000

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
cache = sys.argv[1]

births = json.loads(open(os.path.join(root, 'data/births.js'), encoding='utf8').read()
                    .split('window.BIRTH_DATA = ')[1].strip().rstrip(';'))
ISOS = {c['iso'] for c in births['countries']}
NAME_OF = {c['iso']: c['name'] for c in births['countries']}
codes = json.load(open(os.path.join(root, 'data/iso-codes.json')))
A3_TO_A2 = {c[1]: c[0] for c in codes}
A2_TO_A3 = {c[0]: c[1] for c in codes}

pop = np.load(os.path.join(cache, 'pop01.npy'))
assert pop.shape == (H, W)


# ───────────── raster helpers ─────────────

SS = 3  # supersampling: polygons are drawn at 3x and each cell takes the value at its centre


def fill(grid, geom, value):
    """Burn a (Multi)Polygon into grid with value (cell-centre rule). Returns number of cells set."""
    polys = [geom['coordinates']] if geom['type'] == 'Polygon' else geom['coordinates']
    n = 0
    k = W / 360 * SS
    for rings in polys:
        ext = np.asarray(rings[0], dtype=float)[:, :2]
        if len(ext) < 3:
            continue
        cx, cy = (ext[:, 0] + 180) * (W / 360), (90 - ext[:, 1]) * (H / 180)
        x0, x1 = int(max(np.floor(cx.min()), 0)), int(min(np.floor(cx.max()), W - 1))
        y0, y1 = int(max(np.floor(cy.min()), 0)), int(min(np.floor(cy.max()), H - 1))
        if x1 < x0 or y1 < y0:
            continue
        m = Image.new('L', ((x1 - x0 + 1) * SS, (y1 - y0 + 1) * SS), 0)
        d = ImageDraw.Draw(m)
        for i, ring in enumerate(rings):
            r = np.asarray(ring, dtype=float)[:, :2]
            if len(r) >= 3:
                d.polygon(list(zip((r[:, 0] + 180) * k - x0 * SS - 0.5, (90 - r[:, 1]) * k - y0 * SS - 0.5)), fill=0 if i else 1)
        a = np.asarray(m, dtype=bool)[SS // 2::SS, SS // 2::SS]
        grid[y0:y1 + 1, x0:x1 + 1][a] = value
        n += int(a.sum())
    return n


def geom_area(geom):
    polys = [geom['coordinates']] if geom['type'] == 'Polygon' else geom['coordinates']
    t = 0.0
    for rings in polys:
        e = np.asarray(rings[0], dtype=float)
        x, y = e[:, 0], e[:, 1]
        t += abs(np.dot(x[:-1], y[1:]) - np.dot(x[1:], y[:-1])) / 2
    return t


def biggest_ring_center(geom):
    polys = [geom['coordinates']] if geom['type'] == 'Polygon' else geom['coordinates']
    best = max(polys, key=lambda r: len(r[0]))
    e = np.asarray(best[0], dtype=float)
    return e[:, 0].mean(), e[:, 1].mean()


def dilate(grid, want, allowed_src=None, rounds=3):
    """Give cells in `want` (bool) that are 0 the id of an adjacent non-zero cell, repeatedly."""
    for _ in range(rounds):
        todo = want & (grid == 0)
        if not todo.any():
            break
        new = np.zeros_like(grid)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            nb = np.roll(np.roll(grid, dy, 0), dx, 1)
            if allowed_src is not None:
                nb = np.where(np.roll(np.roll(allowed_src, dy, 0), dx, 1), nb, 0)
            new = np.where((new == 0) & (nb != 0), nb, new)
        grid[todo] = new[todo]
    return grid


# ───────────── level 1: Natural Earth admin-1 ─────────────

GU = {'GUF': 'GF', 'REU': 'RE', 'MYT': 'YT', 'GLP': 'GP', 'MTQ': 'MQ'}  # French overseas departments have their own rows
# Borders follow the UN: a place is its own entry only if it has an ISO 3166-1 code (or is Kosovo). So Somaliland is
# Somalia, Northern Cyprus is Cyprus, Crimea is Ukraine; Åland (AX) and Svalbard (SJ) stand on their own.
A3_FIX = {'SOL': 'SO', 'CYN': 'CY', 'KOS': 'XK', 'PSX': 'PS', 'SAH': 'EH', 'SDS': 'SS', 'ALD': 'AX'}


def iso_for(p):
    if p.get('gu_a3') in GU:
        return GU[p['gu_a3']]
    if p.get('admin') == 'Caribbean Netherlands':
        return 'BQ'
    if (p.get('iso_3166_2') or '').startswith('UA-'):  # Crimea and Sevastopol, filed under Russia in the source
        return 'UA'
    if p.get('adm0_a3') == 'NOR' and (p.get('name') or '').startswith(('Svalbard', 'Jan Mayen')):
        return 'SJ'
    for cand in (A3_FIX.get(p.get('adm0_a3')), p.get('iso_a2'), A3_TO_A2.get(p.get('adm0_a3')), A3_TO_A2.get(p.get('gu_a3'))):
        if cand in ISOS:
            return cand
    return None


feats = json.load(open(os.path.join(cache, 'admin1.geojson'), encoding='utf8'))['features']
feats = [f for f in feats if f.get('geometry')]
for f in feats:
    f['iso'] = iso_for(f['properties'])
    f['area'] = geom_area(f['geometry'])
skipped = sorted({f['properties']['admin'] for f in feats if not f['iso']})
print('admin-1 areas not in the birth table (ignored):', ', '.join(skipped))
feats = [f for f in feats if f['iso']]
feats.sort(key=lambda f: -f['area'])  # small ones drawn last so they survive

a1 = np.zeros((H, W), dtype=np.int32)
for i, f in enumerate(feats):
    fill(a1, f['geometry'], i + 1)
present = np.zeros(len(feats) + 1, dtype=bool)
present[np.unique(a1)] = True
for i, f in enumerate(feats):  # islands smaller than a cell
    if not present[i + 1]:
        lon, lat = biggest_ring_center(f['geometry'])
        x, y = int((lon + 180) * W / 360) % W, min(max(int((90 - lat) * H / 180), 0), H - 1)
        if a1[y, x] == 0 or feats[a1[y, x] - 1]['iso'] != f['iso']:
            a1[y, x] = i + 1
# coastal cells with people whose centre fell in the sea
before = pop[a1 == 0].sum()
dilate(a1, pop > 0, rounds=3)
print(f'people outside any shape: {before:,.0f} -> {pop[a1 == 0].sum():,.0f} of {pop.sum():,.0f}')

f_pop = np.bincount(a1.ravel(), weights=pop.ravel(), minlength=len(feats) + 1)
c_pop = {}
for i, f in enumerate(feats):
    c_pop[f['iso']] = c_pop.get(f['iso'], 0) + f_pop[i + 1]
print('birth-table rows with no cells:', [NAME_OF[i] for i in ISOS if i not in c_pop])

# ───────────── choose the choice level per country ─────────────

units = [None]  # index = id; record = dict(name, parent, iso)
unit = np.zeros((H, W), dtype=np.int32)
feat_to_unit = np.zeros(len(feats) + 1, dtype=np.int32)
country_unit = {}
for i, f in enumerate(feats):
    iso = f['iso']
    if c_pop[iso] < SMALL_COUNTRY:
        if iso not in country_unit:
            units.append(dict(name=None, parent=None, iso=iso))
            country_unit[iso] = len(units) - 1
        feat_to_unit[i + 1] = country_unit[iso]
    else:
        p = f['properties']
        units.append(dict(name=p.get('name_en') or p.get('name') or NAME_OF[iso], parent=None, iso=iso))
        feat_to_unit[i + 1] = len(units) - 1
unit = feat_to_unit[a1]

# ───────────── level 2: split anything over 10M with geoBoundaries ADM2 ─────────────


def fetch_adm2(iso3):
    path = os.path.join(cache, f'adm2-{iso3}.geojson')
    if not os.path.exists(path):
        try:
            req = urllib.request.Request(f'https://www.geoboundaries.org/api/current/gbOpen/{iso3}/ADM2/', headers={'User-Agent': 'data-fetch/1.0'})
            meta = json.load(urllib.request.urlopen(req, timeout=60))
            req = urllib.request.Request(meta['simplifiedGeometryGeoJSON'], headers={'User-Agent': 'data-fetch/1.0'})
            data = urllib.request.urlopen(req, timeout=300).read()
            open(path, 'wb').write(data)
        except Exception as e:  # no ADM2 published for this country
            print(f'  no ADM2 for {iso3}: {e}')
            open(path, 'w').write('{"features": []}')
    return json.load(open(path, encoding='utf8')).get('features', [])


u_pop = np.bincount(unit.ravel(), weights=pop.ravel(), minlength=len(units))
big = [u for u in range(1, len(units)) if u_pop[u] > MAX_CHOICE]
print(f'{len(big)} first-level choices over {MAX_CHOICE:,}')
by_iso = {}
for u in big:
    by_iso.setdefault(units[u]['iso'], []).append(u)

for iso, big_units in sorted(by_iso.items()):
    iso3 = A2_TO_A3.get(iso)
    f2 = [f for f in (fetch_adm2(iso3) if iso3 else []) if f.get('geometry')]
    if not f2:
        continue
    f2.sort(key=lambda f: -geom_area(f['geometry']))
    g2 = np.zeros((H, W), dtype=np.int32)
    for j, f in enumerate(f2):
        fill(g2, f['geometry'], j + 1)
    is_big = np.zeros(len(units) + len(f2) + 1, dtype=bool)
    is_big[big_units] = True
    sub = np.zeros((H, W), dtype=np.int32)  # new unit ids inside the oversized units
    made = 0
    ys, xs = np.nonzero(g2)
    order = np.argsort(g2[ys, xs], kind='stable')
    ys, xs = ys[order], xs[order]
    bounds = np.searchsorted(g2[ys, xs], np.arange(1, len(f2) + 2))
    for j, f in enumerate(f2):
        yy, xx = ys[bounds[j]:bounds[j + 1]], xs[bounds[j]:bounds[j + 1]]
        if len(yy) == 0:
            continue
        homes = unit[yy, xx]
        home = np.bincount(homes).argmax()  # the first-level unit this district mostly lies in
        if home == 0 or not is_big[home]:
            continue
        sel = homes == home
        name = (f['properties'].get('shapeName') or '').strip() or units[home]['name']
        if iso == 'CN':  # source uses run-together pinyin with the unit type attached: "Guangzhoushi", "Nanhuixian"
            for suffix in ('shi', 'xian', 'qu'):
                if name.endswith(suffix) and len(name) - len(suffix) >= 4:
                    name = name[:-len(suffix)]
                    break
        units.append(dict(name=name, parent=units[home]['name'], iso=iso))
        sub[yy[sel], xx[sel]] = len(units) - 1
        made += 1
    in_big = is_big[unit] if is_big.shape[0] > unit.max() else np.isin(unit, big_units)
    # border slivers of an oversized unit not covered by its districts take the neighbouring district;
    # anything further away keeps the first-level name rather than borrowing a wrong one
    for u in big_units:
        mine = unit == u
        if not (sub[mine] != 0).any():
            continue
        part = np.where(mine, sub, 0)
        dilate(part, mine, allowed_src=mine, rounds=2)
        sub[mine] = part[mine]
    unit = np.where(in_big & (sub != 0), sub, unit)
    print(f'  {NAME_OF[iso]}: {len(big_units)} oversized -> {made} second-level choices')

# ───────────── compact ids, write outputs ─────────────

u_pop = np.bincount(unit.ravel(), weights=pop.ravel(), minlength=len(units))
used = np.unique(unit)
used = used[used != 0]
remap = np.zeros(len(units), dtype=np.int32)
remap[used] = np.arange(1, len(used) + 1)
unit = remap[unit]
records = []
ys, xs = np.nonzero(unit)
order = np.argsort(unit[ys, xs], kind='stable')
ys, xs = ys[order], xs[order]
bounds = np.searchsorted(unit[ys, xs], np.arange(1, len(used) + 2))
for k, u in enumerate(used):
    yy, xx = ys[bounds[k]:bounds[k + 1]], xs[bounds[k]:bounds[k + 1]]
    r = units[u]
    records.append([r['name'], r['parent'], r['iso'], int(round(u_pop[u])), int(xx.min()), int(yy.min()), int(xx.max()), int(yy.max())])

# ───────────── regional GDP: each choice's GDP per person relative to its country's average ─────────────
# (optional input gdp01.npy from tools/build_gdp_grid.py; the app multiplies the World Bank national figure by this ratio)
gdp_path = os.path.join(cache, 'gdp01.npy')
if os.path.exists(gdp_path):
    gdp = np.load(gdp_path)
    w = np.where((gdp > 0) & (unit > 0), pop, 0)            # people in cells that have a GDP value
    nu = len(records) + 1
    u_w = np.bincount(unit.ravel(), weights=w.ravel(), minlength=nu)
    u_g = np.bincount(unit.ravel(), weights=(w * gdp).ravel(), minlength=nu)
    c_w, c_g = {}, {}
    for k, rec in enumerate(records):
        c_w[rec[2]] = c_w.get(rec[2], 0) + u_w[k + 1]
        c_g[rec[2]] = c_g.get(rec[2], 0) + u_g[k + 1]
    n_local = 0
    for k, rec in enumerate(records):
        if rec[0] is None or u_w[k + 1] < 0.5 * max(rec[3], 1) or c_w[rec[2]] <= 0:
            continue  # whole-country choice, or too little coverage to trust
        ratio = (u_g[k + 1] / u_w[k + 1]) / (c_g[rec[2]] / c_w[rec[2]])
        ratio = round(float(ratio), 3)  # as measured: no caps
        if ratio != 1:
            rec.append(ratio)
            n_local += 1
    print(f'{n_local} choices have their own GDP ratio')
    for name in ('Bihar', 'Goa', 'Mississippi', 'Massachusetts', 'Shanghai', 'Gansu', 'Lagos', 'Bavaria', 'Moscow', 'São Paulo', 'Île-de-France', 'Paris'):
        print('   ', [(r[0], r[1], r[2], r[8]) for r in records if name in (r[0], r[1]) and len(r) > 8][:3])


def save24(path, arr):
    a = arr.astype(np.uint32)
    rgb = np.dstack([(a >> 16) & 255, (a >> 8) & 255, a & 255]).astype(np.uint8)
    Image.fromarray(rgb, 'RGB').save(path, lossless=True, quality=100, method=6)  # lossless WebP: exact, and smaller than PNG


save24(os.path.join(root, 'data/units.webp'), unit)
people = np.where(unit > 0, pop, 0)
pop_log = POP_LEVELS / float(np.log1p(people.max()))
save24(os.path.join(root, 'data/pop.webp'), np.where(people > 0, np.maximum(np.rint(np.log1p(people) * pop_log), 1), 0) * 256)  # in R and G
json.dump(dict(w=W, h=H, popLog=round(pop_log, 6), units=records), open(os.path.join(root, 'data/units.json'), 'w', encoding='utf8'),
          ensure_ascii=False, separators=(',', ':'))

pops = np.array([r[3] for r in records])
over = sorted([r for r in records if r[3] > MAX_CHOICE], key=lambda r: -r[3])
print(f'{len(records)} choices; {len(over)} still over {MAX_CHOICE:,} holding {sum(r[3] for r in over) / pops.sum():.1%} of people')
for r in over[:40]:
    print(f'   {r[3]:>12,}  {r[0]} / {r[1] or ""} / {NAME_OF[r[2]]}')
lost = sorted(((v, NAME_OF[k]) for k, v in c_pop.items() if v < 1), key=lambda t: t[1])
print('countries with cells but no people in the grid:', [n for _, n in lost])
