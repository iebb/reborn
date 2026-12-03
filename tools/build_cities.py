"""Builds data/cities.json: [name, lon, lat, population, native name?] for every city over 15,000 people.

The native name is added where the country's main language is not written in Latin script (東京, القاهرة, Москва).

Sources (GeoNames, CC BY 4.0), from https://download.geonames.org/export/dump/ :
  cities15000.zip, and optionally alternateNamesV2.zip (large) + countryInfo.txt for the native names.
Usage: python3 tools/build_cities.py <cities15000.txt> [<alternateNamesV2.txt> <countryInfo.txt>]
"""
import json
import os
import sys
import unicodedata

cities = {}
for line in open(sys.argv[1], encoding='utf8'):
    f = line.rstrip('\n').split('\t')
    cities[f[0]] = dict(name=f[1], lon=round(float(f[5]), 3), lat=round(float(f[4]), 3), pop=int(f[14]), cc=f[8])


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
    best = {}  # geonameid -> (score, name)
    for line in open(sys.argv[2], encoding='utf8'):
        f = line.rstrip('\n').split('\t')
        c = cities.get(f[1])
        if not c or not f[2] or c['cc'] not in lang_of:
            continue
        base, full = lang_of[c['cc']]
        lang = f[2].lower()
        if lang.split('-')[0] != base:
            continue
        f += [''] * (10 - len(f))
        if f[6] == '1' or f[7] == '1' or not non_latin(f[3]):  # colloquial, historic, or Latin script
            continue
        score = (4 if f[4] == '1' else 0) + (2 if lang == full else 0) - (1 if f[5] == '1' else 0)
        if base == 'zh':  # simplified on the mainland, traditional in Taiwan, Hong Kong, Macao
            want = 'hant' if c['cc'] in HANT else 'hans'
            score += 3 if want in lang else (-3 if ('hant' in lang or 'hans' in lang or lang in ('zh-tw', 'zh-hk', 'zh-cn')) and lang != full else 0)
        if f[1] not in best or score > best[f[1]][0]:
            best[f[1]] = (score, f[3])
    for gid, (_, name) in best.items():
        cities[gid]['native'] = name
        n_native += 1

rows = [[c['name'], c['lon'], c['lat'], c['pop']] + ([c['native']] if c.get('native') else []) for c in cities.values()]
rows.sort(key=lambda r: -r[3])
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'cities.json')
json.dump(rows, open(out, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print(len(rows), 'cities,', n_native, 'with a native-script name; largest:', rows[:6])
