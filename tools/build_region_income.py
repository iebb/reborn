"""Builds data/region-income.json: measured income of a country's regions relative to its national figure.

{ISO: {"year": .., "regions": {region name: ratio}}}. The app scales the cities of each region so that their
average matches, in place of the estimate it would otherwise make from regional GDP.

So far: China, from the National Bureau of Statistics' disposable income per person by province, as tabulated on
Wikipedia (data/cn-income.wiki). Refresh it with:
  curl -sL "https://en.wikipedia.org/w/index.php?title=List_of_Chinese_provincial-level_divisions_by_disposable_income_per_capita&action=raw" -o data/cn-income.wiki
Usage: python3 tools/build_region_income.py
"""
import json
import os
import re

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
wiki = open(os.path.join(root, 'data/cn-income.wiki'), encoding='utf8').read()
num = lambda t: float(re.sub(r'[^\d.]', '', t))
year = int(re.search(r'! (\d{4}) Rank', wiki).group(1))
national = num(re.search(r"\{\{CHN\}\}''\s*\|\|\s*\|\|\s*'''([\d,]+)'''", wiki).group(1))
regions = {}
for m in re.finditer(r'\|\s*\d+\s*\|\|\s*\[\[([^\]|]+)(?:\|[^\]]*)?\]\]\s*\|\|[^|]*\|\|\s*([\d,]+)', wiki):
    regions[m.group(1).strip()] = round(num(m.group(2)) / national, 4)
out = {'CN': {'year': year, 'regions': regions}}
json.dump(out, open(os.path.join(root, 'data/region-income.json'), 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print(year, 'national', national, len(regions), 'provinces;', sorted(regions.items(), key=lambda kv: -kv[1])[:3], sorted(regions.items(), key=lambda kv: kv[1])[:3])
