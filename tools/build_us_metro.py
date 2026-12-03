"""Builds data/us-metro.json: income of each large US city's area relative to the national figure.

[[city, state, ratio, year], ...] from the Bureau of Economic Analysis's county table of per capita personal income
(CAINC1, every county, latest year with data). No caps: the ratios are what the BEA reports.

Each county's biggest city of 100,000+ people (from data/cities.json) is a main city. Every US place in the
GeoNames list (which records its county) goes to the nearest main city within 60 km, and a county goes to the main
city that sits in it, or else to the one that collects most of its listed population. The city's figure is those counties' total income over their total
population. Other cities get no row; the app folds it into the nearest city that has one.

Inputs:
  CAINC1__ALL_AREAS_*.csv  from https://apps.bea.gov/regional/zip/CAINC1.zip
  cities15000.txt          from https://download.geonames.org/export/dump/cities15000.zip
Usage: python3 tools/build_us_metro.py <CAINC1__ALL_AREAS csv> <cities15000.txt>
"""
import csv
import json
import math
import os
import re
import sys

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
STATES = {'AL': 'Alabama', 'AK': 'Alaska', 'AZ': 'Arizona', 'AR': 'Arkansas', 'CA': 'California', 'CO': 'Colorado', 'CT': 'Connecticut',
          'DE': 'Delaware', 'DC': 'Washington, D.C.', 'FL': 'Florida', 'GA': 'Georgia', 'HI': 'Hawaii', 'ID': 'Idaho', 'IL': 'Illinois',
          'IN': 'Indiana', 'IA': 'Iowa', 'KS': 'Kansas', 'KY': 'Kentucky', 'LA': 'Louisiana', 'ME': 'Maine', 'MD': 'Maryland',
          'MA': 'Massachusetts', 'MI': 'Michigan', 'MN': 'Minnesota', 'MS': 'Mississippi', 'MO': 'Missouri', 'MT': 'Montana',
          'NE': 'Nebraska', 'NV': 'Nevada', 'NH': 'New Hampshire', 'NJ': 'New Jersey', 'NM': 'New Mexico', 'NY': 'New York',
          'NC': 'North Carolina', 'ND': 'North Dakota', 'OH': 'Ohio', 'OK': 'Oklahoma', 'OR': 'Oregon', 'PA': 'Pennsylvania',
          'RI': 'Rhode Island', 'SC': 'South Carolina', 'SD': 'South Dakota', 'TN': 'Tennessee', 'TX': 'Texas', 'UT': 'Utah',
          'VT': 'Vermont', 'VA': 'Virginia', 'WA': 'Washington', 'WV': 'West Virginia', 'WI': 'Wisconsin', 'WY': 'Wyoming'}

# ── BEA: income (thousands of dollars) and population per county ──
rows = list(csv.reader(open(sys.argv[1], encoding='latin-1')))
head = rows[0]
years = [i for i, h in enumerate(head) if h.strip().isdigit()]
income, people, state_fips = {}, {}, {}
for r in rows[1:]:
    if len(r) < len(head):
        continue
    fips, line = r[0].strip().strip('"'), r[4].strip()
    if line == '1':
        income[fips] = r
    elif line == '2':
        people[fips] = r
    m = re.search(r', ([A-Z]{2})\*?$', r[1].strip())
    if m and not fips.endswith('000'):
        state_fips[m.group(1)] = fips[:2]
num = lambda t: float(t) if re.fullmatch(r'[\d.]+', t.strip()) else None
year_col = max(i for i in years if sum(1 for f in income if num(income[f][i]) is not None) > 3000)
year = int(head[year_col])
us = num(income['00000'][year_col]) * 1000 / num(people['00000'][year_col])


def county(fips):
    a, b = income.get(fips), people.get(fips)
    if not a or not b or num(a[year_col]) is None or not num(b[year_col]):
        return None
    return num(a[year_col]) * 1000, num(b[year_col])


# ── cities: candidates from the app's list, counties from GeoNames ──
places = []
for line in open(sys.argv[2], encoding='utf8'):
    f = line.rstrip('\n').split('\t')
    if f[8] == 'US' and f[10] in state_fips:  # New York City has no county of its own in the list (it spans five)
        places.append(dict(name=f[1], lon=float(f[5]), lat=float(f[4]), pop=int(f[14]), st=f[10], fips=state_fips[f[10]] + f[11] if f[11] else None))
where = {(p['name'], round(p['lon'], 3), round(p['lat'], 3)): p for p in places}
cands = []
for c in json.load(open(os.path.join(root, 'data/cities.json'), encoding='utf8'))['cities']:
    p = where.get((c[0], c[1], c[2]))
    if c[3] >= 100000 and len(c) > 6 and c[6] == 'US' and p:
        cands.append(p)


def km(a, b):
    k = 111.2 * math.cos(math.radians((a['lat'] + b['lat']) / 2))
    return math.hypot((a['lon'] - b['lon']) * k, (a['lat'] - b['lat']) * 111.2)


# as in the app, a place sitting inside a much bigger city is part of it (Manhattan in New York City)
cands.sort(key=lambda p: -p['pop'])
kept = []
for p in cands:
    if not any(q['pop'] >= 3 * p['pop'] and km(p, q) <= 3 + 3 * math.sqrt(q['pop'] / 1e6) for q in kept):
        kept.append(p)
# one main city per county: the biggest one in it. The others get no row and join the nearest main city.
main = {}
for i, p in enumerate(kept):
    key = p['fips'] or f"own-{i}"
    if key not in main:
        main[key] = i
anchors = [kept[i] for i in main.values()]
own = {p['fips']: i for i, p in enumerate(anchors) if p['fips']}

claims = {}  # county -> {anchor index: listed population}
for p in places:
    if not p['fips'] or county(p['fips']) is None:
        continue
    best = min(range(len(anchors)), key=lambda i: km(p, anchors[i]))
    if km(p, anchors[best]) <= 60:
        claims.setdefault(p['fips'], {}).setdefault(best, 0)
        claims[p['fips']][best] += max(p['pop'], 1)
won = {}
for fips, by in claims.items():
    won.setdefault(own.get(fips, max(by, key=by.get)), []).append(fips)  # a main city always keeps its own county
cands = anchors

out = []
for i, fl in won.items():
    inc = sum(county(f)[0] for f in fl)
    pop = sum(county(f)[1] for f in fl)
    out.append([cands[i]['name'], STATES[cands[i]['st']], round(inc / pop / us, 5), year])  # fine enough that two cities do not tie by rounding
out.sort(key=lambda r: -r[2])
json.dump(out, open(os.path.join(root, 'data/us-metro.json'), 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print(f'{year}: US ${us:,.0f}; {len(out)} of {len(cands)} cities have counties ({len(claims)} counties used)')
print('highest', out[:8]); print('lowest', out[-5:])
