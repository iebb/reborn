"""Regional figures for the life-score axes in larger countries: data/region-axes.json.

For each region (first-level division, named as in data/cities.json) the file gives how it compares with its own
country, as a ratio to the national figure:
  edu   expected years of schooling (Global Data Lab, Subnational HDI), countries with 250,000+ births a year
  hom   homicides per 100,000 people (Wikipedia tables from national sources: US FBI, Brazil, Mexico, Russia)
  gini  income Gini (US Census, by state, via Wikipedia)
The app multiplies the national World Bank figure by the ratio, so the national level stays the World Bank's.
Freedom has no comparable regional measure, so it stays national.

Usage: python3 tools/build_regions.py <cache-dir>     (downloads are kept in the cache directory)
"""
import difflib
import html
import json
import os
import re
import sys
import unicodedata
import urllib.parse
import urllib.request

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
cache = sys.argv[1]
os.makedirs(cache, exist_ok=True)
UA = {'User-Agent': 'Mozilla/5.0 (data-fetch)'}


def get(url, name):
    path = os.path.join(cache, name)
    if not os.path.exists(path):
        data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120).read()
        open(path, 'wb').write(data)
    return open(path, encoding='utf8').read()


births = json.loads(open(os.path.join(root, 'data/births.js'), encoding='utf8').read()
                    .split('window.BIRTH_DATA = ')[1].strip().rstrip(';'))
codes = {c[0]: c[1] for c in json.load(open(os.path.join(root, 'data/iso-codes.json')))}
cities = json.load(open(os.path.join(root, 'data/cities.json'), encoding='utf8'))
admin_of = {}  # iso2 -> admin-1 names used by its cities
index_of = {}  # (iso2, admin-1 name) -> its index in cities.json's admin1 list: the key the app looks regions up by
for c in cities['cities']:
    if c[5] is not None and c[5] >= 0:
        admin_of.setdefault(c[6], set()).add(cities['admin1'][c[5]])
        index_of[(c[6], cities['admin1'][c[5]])] = c[5]

DROP = r'\b(oblast|oblasts|krai|kray|republic|of|the|autonomous|okrug|region|state|province|federal|district|city|' \
       r'municipality|governorate|department|prefecture|territory|union|national|capital|special|administrative|ao)\b'


def norm(t):
    t = unicodedata.normalize('NFD', t).encode('ascii', 'ignore').decode().lower()
    t = re.sub(DROP, ' ', t)
    return re.sub(r'[^a-z]', '', t)


def match(iso, rows):
    """rows: {source region name: value}. Returns {admin-1 name: value}; grouped sources ("North (A B C)") fan out."""
    names = admin_of.get(iso, set())
    keyed = {norm(n): n for n in names if norm(n)}
    out = {}
    for src, v in rows.items():
        ns = norm(src)
        if not ns:
            continue
        if ns in keyed:
            out.setdefault(keyed[ns], v)
            continue
        inner = re.search(r'\((.*)\)', src)  # a group of regions listed in brackets
        if inner:
            hit = [n for k, n in keyed.items() if len(k) >= 4 and k in norm(inner.group(1))]
            for n in hit:
                out.setdefault(n, v)
            if hit:
                continue
        close = difflib.get_close_matches(ns, list(keyed), n=1, cutoff=0.78)
        if close:
            out.setdefault(keyed[close[0]], v)
    return out


# ───────────── Global Data Lab: expected years of schooling by region ─────────────

def gdl_rows(iso3, ind):
    s = get(f'https://globaldatalab.org/shdi/table/{ind}/?levels=1%2B4&countries={iso3}', f'gdl-{ind}-{iso3}.html')
    rows = {}
    for r in re.findall(r'<tr[^>]*>(.*?)</tr>', s, re.S):
        cells = [html.unescape(re.sub(r'<[^>]+>', '', c)).strip() for c in re.findall(r'<t[dh][^>]*>(.*?)</t[dh]>', r, re.S)]
        nums = [float(x) for x in cells[1:] if re.fullmatch(r'-?\d+(\.\d+)?', x)]
        if cells and nums:
            rows[cells[0]] = nums[-1]
    return rows


out = {}


def put(iso, key, rows, total):
    if not total:
        return 0
    m = match(iso, rows)
    for name, v in m.items():
        out.setdefault(iso, {}).setdefault(str(index_of[(iso, name)]), {})[key] = round(v / total, 3)
    return len(m)


big = [c for c in births['countries'] if c['births'] >= 250000 and len(admin_of.get(c['iso'], ())) > 1]
for c in big:
    iso3 = codes.get(c['iso'])
    try:
        rows = gdl_rows(iso3, 'esch')
    except Exception as e:  # noqa: BLE001
        print('  no GDL table for', c['name'], e)
        continue
    total = rows.pop('Total', None) or rows.pop(c['name'], None)
    n = put(c['iso'], 'edu', {k: v for k, v in rows.items() if '(' not in k or ')' in k}, total)
    print(f'edu  {c["name"]:<34} {n:>3} of {len(admin_of[c["iso"]])} regions')

# ───────────── Wikipedia tables: homicide rate and Gini by region ─────────────


def wiki(title):
    return get('https://en.wikipedia.org/w/index.php?' + urllib.parse.urlencode({'title': title, 'action': 'raw'}),
               'wiki-' + re.sub(r'\W+', '_', title) + '.txt')


def cell_text(c):
    c = re.sub(r'\[\[(?:[^|\]]*\|)?([^\]]*)\]\]', r'\1', c)
    while True:  # innermost templates first: keep their last plain argument (the name in {{flag|X}})
        n = re.sub(r'\{\{([^{}]*)\}\}', lambda m: [a for a in m.group(1).split('|') if '=' not in a][-1] if len(m.group(1).split('|')) > 1 else '', c)
        if n == c:
            break
        c = n
    if '|' in c:  # cell attributes: style="..."|value
        c = c.rsplit('|', 1)[1]
    return re.sub(r"'''?|&nbsp;", '', c).strip()


def table_rows(text, skip=0, col=-1):
    """First column name -> a numeric cell (the last by default), for the (skip+1)-th table in the wikitext."""
    text = re.sub(r'<ref[^>]*/>', '', re.sub(r'<ref[^>/]*>.*?</ref>', '', text, flags=re.S))
    text = re.sub(r'<!--.*?-->', '', text, flags=re.S)
    tables = re.findall(r'\n\{\|(.*?)\n\|\}', text, re.S)
    rows = {}
    for r in tables[skip].split('\n|-')[1:]:
        cells = []
        for line in r.strip().split('\n'):
            if line[:1] in '|!' and not line.startswith('|+'):
                cells += re.split(r'\|\||!!', line[1:])
        cells = [cell_text(x) for x in cells]
        cells = [x for x in cells if x != '' and not re.fullmatch(r'\d{1,2}', x)] if cells and re.fullmatch(r'\d{0,2}', cells[0]) else cells
        if not cells:
            continue
        nums = [float(x.replace(',', '')) for x in cells[1:] if re.fullmatch(r'-?[\d,]*\.?\d+', x.replace(',', ''))]
        if nums:
            rows[cells[0]] = nums[col]
    return rows


SOURCES = [  # iso, axis, page, which table, name of the national row, which number column (first or latest year)
    ('US', 'hom', 'List of U.S. states by intentional homicide rate', 0, 'United States', -1),
    ('BR', 'hom', 'List of Brazilian states by murder rate', 0, 'Brazil', 0),  # rate, homicides, % change
    ('RU', 'hom', 'List of federal subjects of Russia by murder rate', 0, 'Russia', -1),
    ('US', 'gini', 'List of U.S. states and territories by income inequality', 0, 'United States', 0),
]
for iso, key, title, skip, nat, col in SOURCES:
    rows = table_rows(wiki(title), skip, col)
    total = rows.pop(nat, None) or rows.pop('Russian Federation', None)
    if total is None:  # no national row: the plain average of the regions
        total = sum(rows.values()) / len(rows)
    n = put(iso, key, rows, total)
    print(f'{key:<4} {iso} {n} of {len(admin_of[iso])} regions (national {total})')

# Mexico: the homicide table sits inside the "Crime in Mexico" article
text = wiki('Crime in Mexico')
sec = text[text.index('===Homicide by state==='):]
rows = table_rows(sec)
total = rows.pop('Mexico', None) or sum(rows.values()) / len(rows)
print(f'hom  MX {put("MX", "hom", rows, total)} of {len(admin_of["MX"])} regions (national {total:.1f})')

json.dump(out, open(os.path.join(root, 'data/region-axes.json'), 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print('countries with regional figures:', len(out))
def show(iso, name):
    return out.get(iso, {}).get(str(index_of.get((iso, name), -1)))


for iso, name in (('US', 'California'), ('US', 'Louisiana'), ('BR', 'Ceará'), ('MX', 'Colima'), ('CN', 'Beijing'),
                  ('CN', 'Tibet'), ('IN', 'Kerala'), ('IN', 'Bihar'), ('RU', 'Chechnya'), ('NG', 'Lagos'), ('BR', 'São Paulo'), ('BR', 'Bahia')):
    print('  ', iso, name, show(iso, name))
