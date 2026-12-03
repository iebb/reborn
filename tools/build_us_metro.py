"""Builds data/us-metro.json: the median wage of each US metropolitan area relative to the national median.

[[main city, state, ratio, year, median annual wage], ...]. Wages are the Bureau of Labor Statistics' Occupational
Employment and Wage Statistics: annual median wage, all occupations (gross pay of a job; no investment income).
No caps or adjustments.

Each metropolitan area's biggest city of 100,000+ people (from data/cities.json) is its main city; the app folds the
area's other cities into it.

Inputs:
  cities15000.txt   https://download.geonames.org/export/dump/cities15000.zip  (gives each city's county)
  list1_2023.xlsx   https://www2.census.gov/programs-surveys/metro-micro/geographies/reference-files/2023/delineation-files/list1_2023.xlsx
                    (which metropolitan area each county belongs to)
  cache.json        BLS answers are kept here, so a rerun does not ask again (the public service allows 25 requests a day)
Usage: python3 tools/build_us_metro.py <cities15000.txt> <list1_2023.xlsx> <cache.json>
"""
import json
import os
import re
import sys
import urllib.request
import zipfile

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
STATES = {'AL': 'Alabama', 'AK': 'Alaska', 'AZ': 'Arizona', 'AR': 'Arkansas', 'CA': 'California', 'CO': 'Colorado', 'CT': 'Connecticut',
          'DE': 'Delaware', 'DC': 'Washington, D.C.', 'FL': 'Florida', 'GA': 'Georgia', 'HI': 'Hawaii', 'ID': 'Idaho', 'IL': 'Illinois',
          'IN': 'Indiana', 'IA': 'Iowa', 'KS': 'Kansas', 'KY': 'Kentucky', 'LA': 'Louisiana', 'ME': 'Maine', 'MD': 'Maryland',
          'MA': 'Massachusetts', 'MI': 'Michigan', 'MN': 'Minnesota', 'MS': 'Mississippi', 'MO': 'Missouri', 'MT': 'Montana',
          'NE': 'Nebraska', 'NV': 'Nevada', 'NH': 'New Hampshire', 'NJ': 'New Jersey', 'NM': 'New Mexico', 'NY': 'New York',
          'NC': 'North Carolina', 'ND': 'North Dakota', 'OH': 'Ohio', 'OK': 'Oklahoma', 'OR': 'Oregon', 'PA': 'Pennsylvania',
          'RI': 'Rhode Island', 'SC': 'South Carolina', 'SD': 'South Dakota', 'TN': 'Tennessee', 'TX': 'Texas', 'UT': 'Utah',
          'VT': 'Vermont', 'VA': 'Virginia', 'WA': 'Washington', 'WV': 'West Virginia', 'WI': 'Wisconsin', 'WY': 'Wyoming'}
NO_COUNTY = {('New York City', 'NY'): '36061'}  # spans five counties, so the list gives it none

# ── county -> metropolitan area (Census delineation file, read straight from the xlsx) ──
z = zipfile.ZipFile(sys.argv[2])
strs = [re.sub(r'<[^>]+>', '', x) for x in re.findall(r'<si>(.*?)</si>', z.read('xl/sharedStrings.xml').decode('utf8'), re.S)]
cbsa_of, title, state_fips = {}, {}, {}
for row in re.findall(r'<row[^>]*>(.*?)</row>', z.read('xl/worksheets/sheet1.xml').decode('utf8'), re.S):
    cells = {}
    for attrs, v in re.findall(r'<c ([^>]*?)/?>(?:<v>(.*?)</v>)?', row):
        col = re.match(r'r="([A-Z]+)', attrs).group(1)
        cells[col] = strs[int(v)] if 't="s"' in attrs and v else (v or '')
    if re.fullmatch(r'\d{5}', cells.get('A', '')) and cells.get('E', '').startswith('Metropolitan'):
        cbsa_of[cells['J'] + cells['K']] = cells['A']
        title[cells['A']] = cells['D']

# ── main city of each metropolitan area ──
where = {}
for line in open(sys.argv[1], encoding='utf8'):
    f = line.rstrip('\n').split('\t')
    if f[8] == 'US':
        where[(f[1], round(float(f[5]), 3), round(float(f[4]), 3))] = f
st_fips = {}
for fips in cbsa_of:
    pass
# state abbreviation -> FIPS, from the titles' own state lists is unreliable; use the standard table
FIPS = dict(zip('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(),
                '01 02 04 05 06 08 09 10 11 12 13 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31 32 33 34 35 36 37 38 39 40 41 42 44 45 46 47 48 49 50 51 53 54 55 56'.split()))
main = {}
for c in sorted(json.load(open(os.path.join(root, 'data/cities.json'), encoding='utf8'))['cities'], key=lambda c: -c[3]):
    f = where.get((c[0], c[1], c[2]))
    if c[3] < 100000 or len(c) < 7 or c[6] != 'US' or not f or f[10] not in FIPS:
        continue
    county = NO_COUNTY.get((f[1], f[10])) or (FIPS[f[10]] + f[11] if f[11] else None)
    cbsa = cbsa_of.get(county)
    if cbsa and cbsa not in main:
        main[cbsa] = (f[1], STATES[f[10]])

# ── BLS: annual median wage, all occupations, per metropolitan area and for the country ──
cache_path = sys.argv[3]
cache = json.load(open(cache_path)) if os.path.exists(cache_path) else {}
series = {'OEUN000000000000000000013': 'US', **{f'OEUM00{c}00000000000013': c for c in main}}
todo = [s for s in series if s not in cache]
for i in range(0, len(todo), 25):
    req = urllib.request.Request('https://api.bls.gov/publicAPI/v1/timeseries/data/', method='POST',
                                 data=json.dumps({'seriesid': todo[i:i + 25]}).encode(), headers={'Content-Type': 'application/json'})
    answer = json.load(urllib.request.urlopen(req, timeout=90))
    if answer.get('status') != 'REQUEST_SUCCEEDED':
        raise SystemExit(f'BLS: {answer.get("status")} {answer.get("message")}')
    for s in answer['Results']['series']:
        d = s['data'][0] if s['data'] else None
        cache[s['seriesID']] = [int(d['year']), float(d['value'])] if d and re.fullmatch(r'[\d.]+', d['value']) else None
    json.dump(cache, open(cache_path, 'w'))
year, us = cache['OEUN000000000000000000013']
out = []
for s, cbsa in series.items():
    if cbsa != 'US' and cache.get(s):
        city, state = main[cbsa]
        out.append([city, state, round(cache[s][1] / us, 5), cache[s][0], round(cache[s][1])])
out.sort(key=lambda r: -r[2])
json.dump(out, open(os.path.join(root, 'data/us-metro.json'), 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print(f'{year}: US median annual wage ${us:,.0f}; {len(out)} of {len(main)} metropolitan areas have a figure')
print('highest', out[:8]); print('lowest', out[-4:])
print('no figure:', [main[c][0] for s, c in series.items() if c != 'US' and not cache.get(s)])
