"""Builds data/cities.json ([name, lon, lat, population] for every city over 15,000 people) from GeoNames.

Source (CC BY 4.0): https://download.geonames.org/export/dump/cities15000.zip
Usage: python3 tools/build_cities.py <cities15000.txt>
"""
import json
import os
import sys

rows = []
for line in open(sys.argv[1], encoding='utf8'):
    f = line.rstrip('\n').split('\t')
    rows.append([f[1], round(float(f[5]), 3), round(float(f[4]), 3), int(f[14])])
rows.sort(key=lambda r: -r[3])
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'cities.json')
json.dump(rows, open(out, 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print(len(rows), 'cities; largest:', rows[:3])
