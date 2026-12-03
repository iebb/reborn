"""Builds data/us-metro.json: income of US metropolitan areas relative to the national figure.

[[principal city, state, ratio, year], ...] from Wikipedia's "List of United States metropolitan areas by per capita
income" (data/us-metro.wiki):
  - Bureau of Economic Analysis per capita personal income, 2022, for the larger metros (US: $65,470);
  - the Census per capita income table for the rest (US: $21,587 in that census), kept within 0.45-1.25.
Refresh the source with:
  curl -sL "https://en.wikipedia.org/w/index.php?title=List_of_United_States_metropolitan_areas_by_per_capita_income&action=raw" -o data/us-metro.wiki
Usage: python3 tools/build_us_metro.py
"""
import json
import os
import re

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
wiki = open(os.path.join(root, 'data/us-metro.wiki'), encoding='utf8').read()
US_BEA_2022, US_CENSUS = 65470, 21587
STATES = {'AL': 'Alabama', 'AK': 'Alaska', 'AZ': 'Arizona', 'AR': 'Arkansas', 'CA': 'California', 'CO': 'Colorado', 'CT': 'Connecticut',
          'DE': 'Delaware', 'DC': 'Washington, D.C.', 'FL': 'Florida', 'GA': 'Georgia', 'HI': 'Hawaii', 'ID': 'Idaho', 'IL': 'Illinois',
          'IN': 'Indiana', 'IA': 'Iowa', 'KS': 'Kansas', 'KY': 'Kentucky', 'LA': 'Louisiana', 'ME': 'Maine', 'MD': 'Maryland',
          'MA': 'Massachusetts', 'MI': 'Michigan', 'MN': 'Minnesota', 'MS': 'Mississippi', 'MO': 'Missouri', 'MT': 'Montana',
          'NE': 'Nebraska', 'NV': 'Nevada', 'NH': 'New Hampshire', 'NJ': 'New Jersey', 'NM': 'New Mexico', 'NY': 'New York',
          'NC': 'North Carolina', 'ND': 'North Dakota', 'OH': 'Ohio', 'OK': 'Oklahoma', 'OR': 'Oregon', 'PA': 'Pennsylvania',
          'RI': 'Rhode Island', 'SC': 'South Carolina', 'SD': 'South Dakota', 'TN': 'Tennessee', 'TX': 'Texas', 'UT': 'Utah',
          'VT': 'Vermont', 'VA': 'Virginia', 'WA': 'Washington', 'WV': 'West Virginia', 'WI': 'Wisconsin', 'WY': 'Wyoming'}
CITY_ALIAS = {'New York': 'New York City', 'Urban Honolulu': 'Honolulu', 'Louisville/Jefferson County': 'Louisville'}
num = lambda t: float(re.sub(r'[^\d.]', '', t))


def split(name):
    """'San Jose-Sunnyvale-Santa Clara, CA' or 'Bakersfield, California MSA' -> ('San Jose', 'California')."""
    name = re.sub(r'\s*C?MSA\s*$', '', name.replace('–', '-')).strip()
    if ',' not in name:  # "Philadelphia-Camden-Wilmington PA-NJ-DE-MD"
        name = re.sub(r'\s+(?=[A-Z]{2}(-|$))', ', ', name, count=1)
    cities, _, where = name.rpartition(',')
    first_state = re.split(r'-', where.strip())[0].strip().replace('D.C', 'DC').rstrip('.')
    state = STATES.get(first_state, first_state)
    city = re.split(r'-(?=[A-Z])', cities.strip())[0].strip()
    return CITY_ALIAS.get(city, city), state


out = {}
census = wiki[wiki.index('== Census 2010 =='):wiki.index('==See also==')]
for m in re.finditer(r'\|----\n\|\d+\n\|([^\n]+)\n\|[\d,]+\n\|\$([\d,]+)', census):
    city, state = split(m.group(1))
    # the census table is older and its top rows look inconsistent: its ratios are kept within 0.45-1.25
    out[(city, state)] = [city, state, round(min(max(num(m.group(2)) / US_CENSUS, 0.45), 1.25), 3), 2000]
bea = wiki[wiki.index('== U.S. Bureau of Economic Analysis =='):wiki.index('== Census 2010 ==')]
for m in re.finditer(r'\|-\n\|\[\[[^|\]]*\|([^\]]+)\]\][^\n]*\n\|([\d,]+)', bea):
    city, state = split(m.group(1))
    out[(city, state)] = [city, state, round(num(m.group(2)) / US_BEA_2022, 3), 2022]
rows = sorted(out.values(), key=lambda r: -r[2])
json.dump(rows, open(os.path.join(root, 'data/us-metro.json'), 'w', encoding='utf8'), ensure_ascii=False, separators=(',', ':'))
print(len(rows), 'metros;', sum(1 for r in rows if r[3] == 2022), 'from BEA 2022')
print('highest', rows[:5]); print('lowest', rows[-5:])
