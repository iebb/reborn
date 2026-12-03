"""Builds data/cities.json: {admin1: [names], cities: [[name, lon, lat, population, native name or "", admin1 index or -1, country code]]}
for every city over 15,000 people. Sections of a city (GeoNames class PPLX: wards, boroughs) and districts of a
bigger city (see city_districts.py) are left out.

The native name is added where the country's main language is not written in Latin script (東京, القاهرة, Москва).

Sources (GeoNames, CC BY 4.0), from https://download.geonames.org/export/dump/ :
  cities15000.zip, and optionally alternateNamesV2.zip (large) + countryInfo.txt for the native names.
India is handled by state (Tamil in Tamil Nadu, Bengali in West Bengal, Hindi elsewhere), which needs admin1CodesASCII.txt.
Usage: python3 tools/build_cities.py <cities15000.txt> [<alternateNamesV2.txt> <countryInfo.txt> [<admin1CodesASCII.txt>]]
"""
import json
import os
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from city_districts import district_ids  # noqa: E402

cities = {}
for line in open(sys.argv[1], encoding='utf8'):
    f = line.rstrip('\n').split('\t')
    if f[7] == 'PPLX':  # a section of a populated place, not a city
        continue
    cities[f[0]] = dict(name=f[1], lon=round(float(f[5]), 3), lat=round(float(f[4]), 3), pop=int(f[14]), cc=f[8], a1=f[10], a2=f[11])


def non_latin(s):
    """True if the name is written in a script other than Latin."""
    letters = [ch for ch in s if ch.isalpha()]
    return bool(letters) and not any('LATIN' in unicodedata.name(ch, '') for ch in letters)


n_native = 0
if len(sys.argv) > 3:
    lang_of = {}  # country code -> (main language, full tag), e.g. CN -> ('zh', 'zh-CN')
    for line in open(sys.argv[3], encoding='utf8'):
        if line.startswith('#'):
            continue
        f = line.rstrip('\n').split('\t')
        if len(f) > 15 and f[15]:
            tag = f[15].split(',')[0]
            lang_of[f[0]] = (tag.split('-')[0].lower(), tag.lower())
    HANT = {'TW', 'HK', 'MO'}
    # India lists English first, so its cities go by the main language of their state, then Hindi.
    INDIA = {'Tamil Nadu': 'ta', 'Puducherry': 'ta', 'Kerala': 'ml', 'Lakshadweep': 'ml', 'Karnataka': 'kn', 'Andhra Pradesh': 'te',
             'Telangana': 'te', 'Maharashtra': 'mr', 'Goa': 'mr', 'Gujarat': 'gu', 'Dadra and Nagar Haveli and Daman and Diu': 'gu',
             'West Bengal': 'bn', 'Tripura': 'bn', 'Odisha': 'or', 'Punjab': 'pa', 'Assam': 'as', 'Jammu and Kashmir': 'ur',
             'Manipur': 'mni', 'Sikkim': 'ne'}
    state_of = {}
    if len(sys.argv) > 4:
        for line in open(sys.argv[4], encoding='utf8'):
            f = line.rstrip('\n').split('\t')
            state_of[f[0]] = f[1]

    def langs(c):
        """Languages to look for, best first, as (base, full tag)."""
        if c['cc'] == 'IN':
            first = INDIA.get(state_of.get(f"IN.{c['a1']}", ''))
            return ([(first, first)] if first else []) + [('hi', 'hi')]
        return [lang_of[c['cc']]] if c['cc'] in lang_of else []

    best = {}  # geonameid -> (score, name)
    for line in open(sys.argv[2], encoding='utf8'):
        f = line.rstrip('\n').split('\t')
        c = cities.get(f[1])
        if not c or not f[2]:
            continue
        lang = f[2].lower()
        wanted = langs(c)
        rank = next((i for i, (b, _) in enumerate(wanted) if lang.split('-')[0] == b), None)
        if rank is None:
            continue
        base, full = wanted[rank]
        f += [''] * (10 - len(f))
        if f[6] == '1' or f[7] == '1' or not non_latin(f[3]):  # colloquial, historic, or Latin script
            continue
        score = (4 if f[4] == '1' else 0) + (2 if lang == full else 0) - (1 if f[5] == '1' else 0) - 20 * rank
        if base == 'zh':  # simplified on the mainland, traditional in Taiwan, Hong Kong, Macao
            want = 'hant' if c['cc'] in HANT else 'hans'
            score += 3 if want in lang else (-3 if ('hant' in lang or 'hans' in lang or lang in ('zh-tw', 'zh-hk', 'zh-cn')) and lang != full else 0)
        if f[1] not in best or score > best[f[1]][0]:
            best[f[1]] = (score, f[3])
    for gid, (_, name) in best.items():
        cities[gid]['native'] = name
        n_native += 1

# first-level division (state, province, prefecture) of each city, as an index into a shared list
a1_name = {}
if len(sys.argv) > 4:
    for line in open(sys.argv[4], encoding='utf8'):
        f = line.rstrip('\n').split('\t')
        a1_name[f[0]] = f[1]
# districts of a bigger city that GeoNames lists as places of their own
gone = district_ids(cities, a1_name)
for gid in gone:
    del cities[gid]
print(len(gone), 'districts and duplicates left out')

admin1, a1_index = [], {}
rows = []
for c in cities.values():
    name = a1_name.get(f"{c['cc']}.{c['a1']}")
    if name is not None and name not in a1_index:
        a1_index[name] = len(admin1)
        admin1.append(name)
    rows.append([c['name'], c['lon'], c['lat'], c['pop'], c.get('native', ''), a1_index.get(name, -1), c['cc']])
rows.sort(key=lambda r: -r[3])
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'cities.json')
json.dump(dict(admin1=admin1, cities=rows), open(out, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print(len(rows), 'cities,', n_native, 'with a native-script name; largest:', rows[:6])
