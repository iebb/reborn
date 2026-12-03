"""Builds data/pip-median.json: each country's latest surveyed median income, from the World Bank's Poverty and
Inequality Platform. Value = [survey year, median per person per day in 2021 PPP dollars, "income" | "consumption", mean per day].

Get the input with:
  curl -o pip.json "https://api.worldbank.org/pip/v1/pip?country=all&year=all&povline=3&fill_gaps=false&reporting_level=national&format=json"
Usage: python3 tools/build_pip.py pip.json
"""
import json
import os
import sys

last = {}
for x in json.load(open(sys.argv[1])):
    if x.get('median') is None or x.get('reporting_level') != 'national':
        continue
    k = x['country_code']
    if k not in last or x['reporting_year'] > last[k]['reporting_year']:
        last[k] = x
out = {k: [v['reporting_year'], round(v['median'], 3), v['welfare_type'], round(v['mean'], 3) if v.get('mean') else None] for k, v in sorted(last.items())}
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'pip-median.json')
json.dump(out, open(path, 'w'), separators=(',', ':'))
print(len(out), 'countries; oldest survey', min(v[0] for v in out.values()))
