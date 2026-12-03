"""Finds entries in the GeoNames city list that are really districts of a bigger city, so they can be left out.

GeoNames lists many districts as places of their own (Sanxia in New Taipei, Iztapalapa in Mexico City, Neihu in
Taipei). Three rules, each needing only the list itself:

  1. Same second-level unit as a city at least four times its size within 25 km, or twice its size within 10 km
     -> a district of that city.
     (Deliberately strict: a county or prefecture also holds real cities, such as Long Beach or Kunshan.)
  2. Its first-level unit is a city in its own right (Seoul, Moscow, Mexico City, Tokyo): the unit is named after
     its biggest city, every listed place in it lies within 45 km of that city, and that city is at least 0.8 times
     as big as all the others together (they are parts of it, not neighbours) -> everything else is a district.
  3. Same name as a bigger entry within 5 km -> a duplicate.
"""
import math
import unicodedata


def plain(s):
    s = unicodedata.normalize('NFD', s or '')
    return ''.join(ch for ch in s.lower() if 'a' <= ch <= 'z')


def km(a, b):
    k = 111.2 * math.cos(math.radians((a['lat'] + b['lat']) / 2))
    return math.hypot((a['lon'] - b['lon']) * k, (a['lat'] - b['lat']) * 111.2)


def district_ids(cities, a1_name):
    """cities: {id: dict(name, lon, lat, pop, cc, a1, a2)}; a1_name: {"CC.A1": name}. Returns the ids to drop."""
    drop = set()
    by_a2, by_a1 = {}, {}
    for gid, c in cities.items():
        by_a1.setdefault((c['cc'], c['a1']), []).append(gid)
        if c.get('a2'):
            by_a2.setdefault((c['cc'], c['a1'], c['a2']), []).append(gid)
    for ids in by_a2.values():                                   # rule 1
        big = max(ids, key=lambda g: cities[g]['pop'])
        for g in ids:
            if g == big:
                continue
            ratio, d = cities[big]['pop'] / max(cities[g]['pop'], 1), km(cities[g], cities[big])
            if (ratio >= 4 and d <= 25) or (ratio >= 2 and d <= 10):
                drop.add(g)
    for (cc, a1), ids in by_a1.items():                          # rule 2
        if len(ids) < 2:
            continue
        big = max(ids, key=lambda g: cities[g]['pop'])
        unit, main = plain(a1_name.get(f'{cc}.{a1}')), plain(cities[big]['name'])
        if not unit or not main or not (unit in main or main in unit):
            continue
        rest = sum(cities[g]['pop'] for g in ids if g != big)
        if cities[big]['pop'] >= 0.8 * rest and all(km(cities[g], cities[big]) <= 45 for g in ids):
            drop.update(g for g in ids if g != big)
    order = sorted(cities, key=lambda g: -cities[g]['pop'])      # rule 3
    seen = {}
    for g in order:
        c = cities[g]
        key = (c['cc'], plain(c['name']))
        if any(km(c, cities[o]) <= 5 for o in seen.get(key, [])):
            drop.add(g)
        else:
            seen.setdefault(key, []).append(g)
    return drop
