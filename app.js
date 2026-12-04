import * as THREE from 'three';

const d3 = window.d3;
const topojson = window.topojson;
const { year, total, countries } = window.BIRTH_DATA;

const $ = (id) => document.getElementById(id);
// Interface language (see i18n.js): tr() looks up a string, trParts() does the same with DOM nodes as placeholders,
// cName() gives a country's name in that language.
const { t: tr, parts: trParts, country: cName, lang: LANG } = window.I18N;
const NUM_LOCALE = { 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' }[LANG] ?? LANG;
const fmt = (n, digits) => n.toLocaleString(NUM_LOCALE, digits == null ? undefined : { minimumFractionDigits: digits, maximumFractionDigits: digits });
const shortFmt = new Intl.NumberFormat(NUM_LOCALE, { notation: 'compact', maximumSignificantDigits: 2 });
const compactFmt = new Intl.NumberFormat(NUM_LOCALE, { notation: 'compact', compactDisplay: 'long', maximumSignificantDigits: 2 });
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
// Phones and small tablets: lighter textures, and the globe sits higher to leave room for the card.
const compact = () => innerWidth <= 760;
const lowPower = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;

window.I18N.applyStatic({ year, n: fmt(Math.round(total)) });
{
  const pick = $('lang');
  for (const [code, label] of Object.entries(window.I18N.LANGS)) pick.add(new Option(label, code, false, code === LANG));
  pick.addEventListener('change', () => window.I18N.setLang(pick.value));
}

// ───────────────────────── birth-weighted sampling ─────────────────────────

const cumulative = [];
{
  let acc = 0;
  for (const c of countries) cumulative.push((acc += c.births));
}
countries.forEach((c, i) => (c.rank = i + 1));
// Births at sea (an option in the settings): babies born aboard migrant boats, cruise ships, ferries and fishing
// boats. No one counts them; about 500 a year is a rough estimate. They are an extra entry after the countries.
const SEA = { name: 'At sea', iso: 'SEA', births: 500, sea: true };
countries.push(SEA);
SEA.rank = countries.length;

function pickCountry() {
  const r = Math.random() * total;
  let lo = 0, hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] > r) hi = mid; else lo = mid + 1;
  }
  return countries[lo];
}

// Overseas parts that share a shape with the mainland but are listed separately
// in the birth table (or are near-empty): keep darts on the mainland.
const KEEP = {
  France: ([lon, lat]) => lon > -6 && lon < 10 && lat > 41 && lat < 52,
  Norway: ([, lat]) => lat < 72,
  Netherlands: ([, lat]) => lat > 50,
};

function polygonsOf(c) {
  if (c.polys) return c.polys;
  const g = c.feature.geometry;
  const rings = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  let polys = rings.map((coordinates) => {
    const geom = { type: 'Polygon', coordinates };
    return { geom, area: d3.geoArea(geom), bounds: d3.geoBounds(geom), centroid: d3.geoCentroid(geom) };
  });
  const keep = KEEP[c.name];
  if (keep) polys = polys.filter((p) => keep(p.centroid));
  c.polyArea = polys.reduce((a, p) => a + p.area, 0);
  return (c.polys = polys);
}

// Uniform random point inside the country's land area.
function randomPointIn(c) {
  if (!c.feature) return [c.pt[0] + (Math.random() - 0.5) * 0.1, c.pt[1] + (Math.random() - 0.5) * 0.1];
  const polys = polygonsOf(c);
  let r = Math.random() * c.polyArea;
  let poly = polys[polys.length - 1];
  for (const p of polys) { if ((r -= p.area) <= 0) { poly = p; break; } }
  let [[w, s], [e, n]] = poly.bounds;
  if (e < w) e += 360; // crosses the antimeridian
  const sinS = Math.sin((s * Math.PI) / 180), sinN = Math.sin((n * Math.PI) / 180);
  for (let i = 0; i < 300; i++) {
    let lon = w + Math.random() * (e - w);
    if (lon > 180) lon -= 360;
    const lat = (Math.asin(sinS + Math.random() * (sinN - sinS)) * 180) / Math.PI;
    if (d3.geoContains(poly.geom, [lon, lat])) return [lon, lat];
  }
  return poly.centroid;
}

// ───────────────────────── population-weighted places ─────────────────────────
// data/units.webp holds, per 0.1° cell, the id of the "choice" it belongs to (a small country, a province,
// or a district of an oversized province); data/pop.webp holds how many people live in that cell.

const grid = { w: 0, h: 0, ids: null, cells: null, cum: null, units: [] };

async function readRaster(url) {
  const blob = await (await fetch(url, { cache: 'no-cache' })).blob();
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const cv = document.createElement('canvas');
  cv.width = bmp.width; cv.height = bmp.height;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0);
  return cx.getImageData(0, 0, bmp.width, bmp.height).data;
}

// Plain place names: "Osaka Prefecture" → "Osaka", "Lagos State" → "Lagos", "Suwon-si" → "Suwon".
// A name that would be left as a bare direction ("Central Province"), a country's name or a stub is kept whole.
const NAME_SUFFIX = /(\s+(prefecture|state|province|voivodeship|oblast|krai|governorate|county|department|region)|-(si|gun|gu|do))$/i;
const BARE = /^(north|south|east|west|central|northern|southern|eastern|western|upper|lower|capital|federal|free|lake|river|rivers|plateau|coast|maritime)(\s|-|$)/i;
const COUNTRY_NAMES = new Set(countries.map((c) => c.name));
function simpleName(name) {
  if (!name) return name;
  const base = name.replace(/\s*[\[(][^\])]*[\])]\s*$/, '').trim() || name; // drop a trailing "(…)" or "[…]"
  const cut = base.replace(NAME_SUFFIX, '').trim();
  return cut.length >= 4 && !BARE.test(cut) && !COUNTRY_NAMES.has(cut) ? cut : base; // "Niger State" stays: Niger is a country
}

async function loadGrid() {
  const [meta, ud, pd] = await Promise.all([
    fetch('data/units.json', { cache: 'no-cache' }).then((r) => r.json()),
    readRaster('data/units.webp'),
    readRaster('data/pop.webp'),
  ]);
  const n = meta.w * meta.h, nu = meta.units.length;
  const ids = new Uint16Array(n);
  const start = new Uint32Array(nu + 2);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const id = (ud[j] << 16) | (ud[j + 1] << 8) | ud[j + 2];
    ids[i] = id;
    if (id && (pd[j] | pd[j + 1] | pd[j + 2])) start[id + 1]++;
  }
  for (let u = 1; u < nu + 2; u++) start[u] += start[u - 1]; // start[id] = first slot of that unit
  const cursor = start.slice();
  const cells = new Uint32Array(start[nu + 1]);
  const cum = new Float64Array(cells.length);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const id = ids[i];
    if (!id) continue;
    const p = (pd[j] << 16) | (pd[j + 1] << 8) | pd[j + 2];
    if (!p) continue;
    const k = cursor[id]++;
    cells[k] = i;
    cum[k] = p / meta.popScale;
  }
  const byIso = new Map(countries.map((c) => [c.iso, c]));
  grid.units = meta.units.map(([name, parent, iso, , x0, y0, x1, y1, ratio = 1], idx) => {
    const id = idx + 1, a = start[id], b = start[id + 1];
    for (let k = a + 1; k < b; k++) cum[k] += cum[k - 1];
    const u = { id, gid: id, name: simpleName(name), parent: simpleName(parent), ratio, country: byIso.get(iso), x0, y0, x1, y1, a, b, pop: b > a ? cum[b - 1] : 0 };
    if (u.country && u.pop > 0) (u.country.units ??= []).push(u);
    return u;
  });
  for (const c of countries) if (c.units) c.gridPop = c.units.reduce((t, u) => t + u.pop, 0);
  const gid = new Uint16Array(nu + 1); // unit id → id of the place it is shown as (itself, or the city it is part of)
  for (let i = 0; i <= nu; i++) gid[i] = i;
  Object.assign(grid, { w: meta.w, h: meta.h, ids, cells, cum, gid });
}

// Districts are never shown below city level: a district that is part of a big city (Seo-gu in Incheon,
// Meguro in Tokyo, Kings County in New York) is shown as that city, together with the city's other districts.
// Runs once the grid and the city list are both loaded.
const plainName = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\[.*?\]/g, '')
  .replace(/^(kota|kabupaten|city of)\s+/, '').replace(/[-\s](si|gun|gu|shi|city|district|county|municipality)\s*$/, '')
  .replace(/[^a-z]/g, '');

const WARD_NAME = /(-gu|-ku|\sdistrict|\sward)(\s*\[.*\])?\s*$/i, WARD_NATIVE = /[区區구]$/;

// Every landing is named after a city, not a region. Each country's candidates are its cities of 100,000+ people
// (the 1,000 largest at most; a country with fewer than five such cities fills up with its next largest), and a
// landing belongs to the nearest candidate in its country. Runs once the grid and the city list are loaded.
const CITY_MIN = 100000, CITY_MAX = 3000, CITY_FLOOR = 5, CITY_ALONE_KM = 200;
const CITY_STATES = new Set(['SG', 'HK', 'MO', 'MC', 'GI', 'VA']); // Singapore, Hong Kong, Macao, Monaco, Gibraltar, Vatican
const CITY_PROVINCES = { CN: new Set(['Shanghai', 'Beijing', 'Tianjin']) }; // provinces that are a single city
const CITY_STATE_NAME = { MO: 'Macau', VA: 'Vatican City' }; // where the city's listed name differs from the country's
// Their residents, since the population grid's border squares pull in the neighbours (Hong Kong was counting part
// of Shenzhen). Rounded official figures.
const CITY_STATE_POP = { HK: 7500000, SG: 6040000, MO: 690000, MC: 39000, GI: 34000, VA: 800 };
function buildCityPlaces() {
  const { w, h, ids, cells, cum, units } = grid;
  const unitAt = (lon, lat) => { // the choice a point falls in, looking a cell or two around for coastal cities
    const x = Math.floor((lon + 180) * (w / 360)), y = Math.min(Math.max(Math.floor((90 - lat) * (h / 180)), 0), h - 1);
    for (let r = 0; r <= 2; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const id = ids[Math.min(Math.max(y + dy, 0), h - 1) * w + ((x + dx + w) % w)];
          if (id) return units[id - 1];
        }
      }
    }
    return null;
  };
  const byCountry = new Map();
  const byIso = new Map(countries.map((c) => [c.iso, c]));
  for (const bucket of cityBuckets.values()) {
    for (const c of bucket) {
      if (WARD_NAME.test(c[0])) continue; // a ward of a city, not a city
      const u = unitAt(c[1], c[2]);
      // The city's own country code decides which country it belongs to. (Going by the map cell it sits in put
      // border cities on the wrong side: Shenzhen in Hong Kong, a Singapore district in Malaysia.)
      const country = (c[6] && byIso.get(c[6])) || u?.country;
      if (!country?.units) continue;
      let list = byCountry.get(country);
      if (!list) byCountry.set(country, (list = []));
      list.push({ c, u: u?.country === country ? u : null });
    }
  }
  const places = [null]; // index = place id
  const pidK = new Uint16Array(cells.length), pid = new Uint16Array(w * h);
  for (const [country, list] of byCountry) {
    list.sort((x, y) => y.c[3] - x.c[3]);
    if (CITY_STATES.has(country.iso)) { // the city the country is named after, not merely its biggest listed place
      const own = list.find(({ c }) => plainName(c[0]) === plainName(CITY_STATE_NAME[country.iso] ?? country.name));
      if (own) list.splice(0, list.length, own);
    }
    const chosen = [];
    const regionPop = new Map(); // people per first-level division
    for (const ru of country.units) { const key = ru.parent ?? ru.name ?? ''; regionPop.set(key, (regionPop.get(key) ?? 0) + ru.pop); }
    const single = CITY_STATES.has(country.iso); // a country that is one city gets exactly one
    for (const { c, u } of list) {
      if (chosen.length >= (single ? 1 : CITY_MAX)) break;
      const kLon = 111.2 * Math.cos((c[2] * Math.PI) / 180);
      if (c[3] < CITY_MIN && chosen.length >= CITY_FLOOR) {
        // A smaller town still counts as a city when it stands alone (no city of its country within 200 km) or
        // holds a tenth of its region's people (its province, or the whole country where that is not split up).
        const alone = !chosen.some((p) => Math.hypot((p.city[1] - c[1]) * kLon, (p.city[2] - c[2]) * 111.2) < CITY_ALONE_KM);
        const region = u ? regionPop.get(u.parent ?? u.name ?? '') : country.gridPop;
        if (!alone && !(c[3] >= 0.1 * (region ?? Infinity))) continue;
      }
      // skip a place sitting inside a much bigger city (a borough listed as a city of its own)
      const shadowed = chosen.some((p) => p.city[3] >= 3 * c[3]
        && Math.hypot((p.city[1] - c[1]) * kLon, (p.city[2] - c[2]) * 111.2) <= 3 + 3 * Math.sqrt(p.city[3] / 1e6));
      if (shadowed) continue;
      // a district of a city that is its own province (Baoshan and Songjiang in Shanghai) is that city
      const prov = c[5] ?? u?.parent ?? u?.name;
      if (CITY_PROVINCES[country.iso]?.has(prov) && plainName(c[0]) !== plainName(prov)) continue;
      const province = single ? null : c[5] ?? u?.parent ?? u?.name ?? null; // first-level division the city sits in
      const place = {
        pid: places.length, name: c[0], native: c[4] ?? null, parent: province, country, city: c,
        pop: 0, ratio: 0, x0: w, y0: h, x1: 0, y1: 0,
      };
      places.push(place);
      chosen.push(place);
    }
    if (single && chosen[0] && CITY_STATE_POP[country.iso]) chosen[0].shownPop = CITY_STATE_POP[country.iso];
    // Each populated cell goes to the nearest city. Where cities crowd together, one can be left with almost
    // nothing (Chigasaki, squeezed between its neighbours, kept a sliver of coast): a city whose area holds under
    // 40% of its own population (judged on at most 400,000, since listed figures for big cities are whole metro
    // areas) is dropped and its cells shared out again among the rest.
    let active = chosen, dropped = null;
    for (let pass = 0; ; pass++) {
      // After the first pass only the cells of dropped cities move: removing a city never changes which of the
      // remaining ones is nearest to any other cell.
      if (!dropped) for (const p of active) { p.pop = 0; p.ratio = 0; p.x0 = w; p.y0 = h; p.x1 = 0; p.y1 = 0; }
      const n = active.length;
      const lons = Float32Array.from(active, (p) => p.city[1]), lats = Float32Array.from(active, (p) => p.city[2]);
      // cities bucketed by whole degree, so each cell only looks at the cities around it (rings outwards until no
      // nearer one can exist); the result is the same as checking every city, in a fraction of the time
      const buckets = new Map();
      for (let i = 0; i < n; i++) {
        const key = (Math.floor(lons[i]) + 180) * 1000 + Math.floor(lats[i]) + 90;
        const list = buckets.get(key);
        if (list) list.push(i); else buckets.set(key, [i]);
      }
      const check = (i, lon, lat, cosLat) => {
        let dl = Math.abs(lons[i] - lon);
        if (dl > 180) dl = 360 - dl;
        const dx = dl * cosLat, dy = lats[i] - lat;
        return dx * dx + dy * dy;
      };
      for (const u of country.units) {
        for (let k = u.a; k < u.b; k++) {
          if (dropped && !dropped.has(pidK[k])) continue;
          const cell = cells[k], x = cell % w, y = (cell / w) | 0;
          const lon = -180 + (x + 0.5) * (360 / w), lat = 90 - (y + 0.5) * (180 / h);
          const cosLat = Math.cos((lat * Math.PI) / 180);
          let best = 0, bestD = Infinity;
          if (n <= 24) {
            for (let i = 0; i < n; i++) { const d = check(i, lon, lat, cosLat); if (d < bestD) { bestD = d; best = i; } }
          } else {
            const bx = Math.floor(lon) + 180, by = Math.floor(lat) + 90;
            for (let r = 0; r <= 360; r++) {
              // anything in ring r is at least r - 1 degrees away in latitude, or (r - 1) x cos(lat) in longitude
              const floor = Math.max(r - 1, 0), minD = floor * floor * Math.min(cosLat * cosLat, 1);
              if (minD > bestD) break;
              for (let dy = -r; dy <= r; dy++) {
                const yy = by + dy;
                if (yy < 0 || yy > 180) continue;
                const edge = dy === -r || dy === r;
                for (let dx = -r; dx <= r; dx += edge || r === 0 ? 1 : 2 * r) {
                  const list = buckets.get((((bx + dx) % 360) + 360) % 360 * 1000 + yy);
                  if (!list) continue;
                  for (const i of list) {
                    const d = check(i, lon, lat, cosLat);
                    if (d < bestD || (d === bestD && i < best)) { bestD = d; best = i; }
                  }
                }
              }
            }
          }
          const p = active[best], people = cum[k] - (k > u.a ? cum[k - 1] : 0);
          p.pop += people;
          p.ratio += people * u.ratio;
          if (x < p.x0) p.x0 = x;
          if (x > p.x1) p.x1 = x;
          if (y < p.y0) p.y0 = y;
          if (y > p.y1) p.y1 = y;
          pidK[k] = p.pid;
          pid[cell] = p.pid;
        }
      }
      const starved = single || pass >= 8 ? [] : active.filter((p) => p.pop < 0.4 * Math.min(p.city[3], 400000));
      if (!starved.length || active.length < 2) break;
      // of a starved city and its nearest neighbour, the smaller one goes (so a capital crowded by its suburbs
      // keeps its name, and a borough beside its city does not)
      const out = new Set();
      for (const p of starved) {
        const kLon = Math.cos((p.city[2] * Math.PI) / 180);
        let near = null, bestD = Infinity;
        for (const q of active) {
          if (q === p || out.has(q)) continue;
          const d = ((q.city[1] - p.city[1]) * kLon) ** 2 + (q.city[2] - p.city[2]) ** 2;
          if (d < bestD) { bestD = d; near = q; }
        }
        if (near) out.add(near.city[3] < p.city[3] ? near : p);
      }
      if (!out.size) break;
      for (const p of out) { p.pop = 0; p.ratio = 0; }
      active = active.filter((p) => !out.has(p));
      dropped = new Set([...out].map((p) => p.pid));
    }
    for (const p of chosen) {
      // the local factor is the regional GDP ratio as measured, with no compression or cap
      p.ratio = p.pop > 0 ? p.ratio / p.pop : 1;
    }
  }
  Object.assign(grid, { places, pidK, pid });
  indexPlaceCells();
  return places.length - 1;
}

function indexPlaceCells() {
  const { places, pidK, cells, cum, units } = grid;
  // each city's cells, grouped, with running population: lets a birth be drawn straight from a chosen city
  const fill = new Uint32Array(places.length + 1);
  for (let k = 0; k < cells.length; k++) if (pidK[k]) fill[pidK[k]]++;
  let acc = 0;
  for (let i = 1; i < places.length; i++) { places[i].s = acc; acc += fill[i]; places[i].e = acc; fill[i] = places[i].s; }
  const placeCells = new Uint32Array(acc), placeCum = new Float64Array(acc);
  for (const u of units) {
    for (let k = u.a; k < u.b; k++) {
      const id = pidK[k];
      if (!id) continue;
      const at = fill[id]++;
      placeCells[at] = cells[k];
      placeCum[at] = cum[k] - (k > u.a ? cum[k - 1] : 0);
    }
  }
  for (let i = 1; i < places.length; i++) for (let j = places[i].s + 1; j < places[i].e; j++) placeCum[j] += placeCum[j - 1];
  Object.assign(grid, { placeCells, placeCum });
}

// United States: regional GDP is a poor guide to what people earn (it put oil-county Bakersfield near the top and
// Boston barely above average), so US cities use measured metro-area income instead (data/us-metro.json).
let usMetro = [];
let wageBeta = 1;
// Outside the countries with measured local wages, a city's wage is the national one scaled by its regional
// output per head, using the relation measured on US metros instead of taking output at face value (oil, mining
// and head-office districts have several times the output and nothing like several times the pay).
function applyWageElasticity() {
  for (const p of grid.places) {
    if (!p || p.pop <= 0 || p.country.iso === 'US' || !(p.ratio > 0)) continue;
    p.ratio **= wageBeta;
  }
}
function applyUsMetro() {
  let us = grid.places.filter((p) => p && p.pop > 0 && p.country.iso === 'US');
  if (!us.length || !usMetro.length) return;
  const byKey = new Map(usMetro.map(([city, state, ratio]) => [`${city}|${state}`, ratio]));
  const anchors = [];
  let fitXY = 0, fitXX = 0;
  for (const p of us) {
    const state = /Columbia/.test(p.parent ?? '') ? 'Washington, D.C.' : p.parent;
    const ratio = byKey.get(`${p.name}|${state}`);
    if (ratio == null) continue;
    if (p.ratio > 0) { fitXY += Math.log(ratio) * Math.log(p.ratio) * p.pop; fitXX += Math.log(p.ratio) ** 2 * p.pop; }
    p.ratio = ratio; // the measured median wage, as the BLS reports it
    anchors.push(p);
  }
  // How far wages follow regional output, measured on these metros (where both are known): wage ratio =
  // output ratio ^ wageBeta. It comes out near a half: an area with twice the output per head pays about 1.4x.
  if (fitXX > 0) wageBeta = Math.min(Math.max(fitXY / fitXX, 0.2), 1);
  const anchored = new Set(anchors), absorbed = new Map();
  for (const p of us) {
    if (anchored.has(p)) continue;
    // a suburb takes its metro's figure; a city far from any listed metro keeps the model's
    const kLon = 111.2 * Math.cos((p.city[2] * Math.PI) / 180);
    let near = null, best = 60;
    for (const a of anchors) {
      const km = Math.hypot((a.city[1] - p.city[1]) * kLon, (a.city[2] - p.city[2]) * 111.2);
      if (km < best) { best = km; near = a; }
    }
    if (near) p.ratio = near.ratio;
    else if (p.ratio > 0) p.ratio **= wageBeta; // no measured figure nearby: the output-based estimate, as elsewhere
    // it is simply part of that metropolis, state line or not: one place, not a row of identical ones
    if (near) absorbed.set(p, near);
  }
  if (absorbed.size) {
    const to = new Uint16Array(grid.places.length);
    for (let i = 0; i < to.length; i++) to[i] = i;
    for (const [p, into] of absorbed) {
      to[p.pid] = into.pid;
      into.pop += p.pop;
      into.x0 = Math.min(into.x0, p.x0); into.y0 = Math.min(into.y0, p.y0);
      into.x1 = Math.max(into.x1, p.x1); into.y1 = Math.max(into.y1, p.y1);
      p.pop = 0;
    }
    const { pidK, pid } = grid;
    for (let k = 0; k < pidK.length; k++) pidK[k] = to[pidK[k]];
    for (let i = 0; i < pid.length; i++) if (pid[i]) pid[i] = to[pid[i]];
    indexPlaceCells();
    us = us.filter((p) => p.pop > 0);
  }
}

// Countries with measured income by region (data/region-income.json; China's provinces so far): each region's
// cities are scaled so that their average is the region's real figure. Differences between cities inside a region
// still come from regional GDP.
let regionIncome = {};
function applyRegionIncome() {
  for (const [iso, { regions }] of Object.entries(regionIncome)) {
    const table = Object.entries(regions).map(([name, ratio]) => [plainName(name), ratio]);
    const groups = new Map();
    for (const p of grid.places) {
      if (!p || p.pop <= 0 || p.country.iso !== iso || !p.parent) continue;
      const key = plainName(p.parent);
      const hit = table.find(([name]) => name === key) ?? table.find(([name]) => key.startsWith(name) || name.startsWith(key));
      if (!hit) continue;
      let g = groups.get(hit[0]);
      if (!g) groups.set(hit[0], (g = { ratio: hit[1], places: [] }));
      g.places.push(p);
    }
    for (const g of groups.values()) {
      const mean = g.places.reduce((t, p) => t + p.ratio * p.pop, 0) / g.places.reduce((t, p) => t + p.pop, 0);
      for (const p of g.places) p.ratio *= g.ratio / mean;
    }
  }
}

// A suburb is paid like its metropolis: a city within 50 km of one at least five times its size takes that city's
// local factor. (Otherwise the squares a suburb happens to own decide it: Asaka and Kawaguchi came out above Tokyo.)
function applySuburbs() {
  const byCountry = new Map();
  for (const p of grid.places) {
    if (!p || p.pop <= 0 || !p.city || p.country.iso === 'US') continue; // US cities have measured metro wages
    let list = byCountry.get(p.country);
    if (!list) byCountry.set(p.country, (list = []));
    list.push(p);
  }
  for (const list of byCountry.values()) {
    list.sort((a, b) => b.city[3] - a.city[3]);
    for (let i = 1; i < list.length; i++) {
      const p = list[i], kLon = 111.2 * Math.cos((p.city[2] * Math.PI) / 180);
      for (let j = 0; j < i; j++) {
        const q = list[j];
        if (q.city[3] < 5 * p.city[3]) break; // the rest are smaller still
        if (Math.hypot((q.city[1] - p.city[1]) * kLon, (q.city[2] - p.city[2]) * 111.2) <= 50) { p.ratio = q.ratio; break; }
      }
    }
  }
}

// Whatever the local figures are built from, a country's cities must average out to the national figure.
function normaliseRatios() {
  const sums = new Map();
  for (const p of grid.places) {
    if (!p || p.pop <= 0) continue;
    const t = sums.get(p.country) ?? [0, 0];
    t[0] += p.ratio * p.pop; t[1] += p.pop;
    sums.set(p.country, t);
  }
  for (const p of grid.places) {
    if (!p || p.pop <= 0) continue;
    const [a, b] = sums.get(p.country);
    if (a > 0) p.ratio /= a / b;
  }
}

// ───────────────────────── settings: which cities are in play ─────────────────────────
// Excluded countries, and an optional area drawn on the globe (only cities inside it can come up).
const SETTINGS_KEY = 'reborn-settings';
const settings = { banned: new Set(), area: null, sea: false };
try {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');
  if (saved) {
    settings.banned = new Set(saved.banned ?? []);
    settings.area = Array.isArray(saved.area) && saved.area.length >= 3 ? saved.area : null;
    settings.sea = !!saved.sea;
  }
} catch { /* storage blocked or corrupt: start clean */ }
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ banned: [...settings.banned], area: settings.area, sea: settings.sea })); } catch { /* storage blocked */ }
}
// A drawn ring as a polygon whose inside is the smaller side, whichever way round it was drawn.
function areaGeo(ring) {
  const geo = { type: 'Polygon', coordinates: [[...ring, ring[0]]] };
  if (d3.geoArea(geo) > 2 * Math.PI) geo.coordinates[0].reverse();
  return geo;
}
let drawing = null; // { pts: [[lon, lat], …] } while an area is being drawn

// Everything a dart can currently be named after, weighted by births: cities, plus the few countries that have
// no city list of their own. Rebuilt whenever the settings change.
const pool = { items: [], cum: [], total: 0, cities: 0, share: 0 };
function rebuildPool() {
  const area = settings.area ? areaGeo(settings.area) : null;
  const withCities = new Set();
  const items = [], cum = [];
  let acc = 0, cities = 0;
  for (const p of grid.places) {
    if (!p) continue;
    withCities.add(p.country);
    if (p.pop <= 0 || settings.banned.has(p.country.iso)) continue;
    if (area && !d3.geoContains(area, [p.city[1], p.city[2]])) continue;
    acc += (p.country.births * p.pop) / p.country.gridPop;
    items.push(p); cum.push(acc); cities++;
  }
  if (!area) {
    for (const c of countries) {
      if (withCities.has(c) || settings.banned.has(c.iso) || (c.sea && !settings.sea)) continue;
      acc += c.births;
      items.push(c); cum.push(acc);
    }
  }
  Object.assign(pool, { items, cum, total: acc, cities, share: acc / total });
  const empty = !items.length;
  document.querySelector('#hint [data-i18n="hint1"]').textContent = tr(empty ? 'noneInPlay' : 'hint1');
  document.querySelector('#hint [data-i18n="hint2"]').textContent = empty ? '' : tr('hint2');
  if (empty) $('hint').classList.remove('gone');
  $('settings-open').classList.toggle('on', settings.banned.size > 0 || !!settings.area);
}

// Places too small for the city list still have a main settlement: [name, lon, lat].
const LONE_CITY = {
  PN: ['Adamstown', -130.101, -25.066], CX: ['Flying Fish Cove', 105.679, -10.422], CC: ['West Island', 96.829, -12.157],
  NF: ['Kingston', 167.955, -29.056], MF: ['Marigot', -63.082, 18.068], TK: ['Fakaofo', -171.246, -9.365],
};

// One birth: a city in play (by its share of births), then a spot in its area (by where people live).
function pickItem() {
  const n = pool.items.length;
  if (!n) return null;
  const r = Math.random() * pool.total;
  let lo = 0, hi = n - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pool.cum[mid] > r) hi = mid; else lo = mid + 1; }
  return pool.items[lo];
}
function drawBirth() {
  const it = pickItem();
  return it ? birthFrom(it) : null;
}
function birthFrom(it) {
  if (it.sea) return { country: it, unit: null, ...seaPoint() };
  if (!it.city) { // a country without a city list: its one settlement, if it has one
    const lone = LONE_CITY[it.iso];
    if (lone && !it.units) return { country: it, unit: null, lon: lone[1] + (Math.random() - 0.5) * 0.02, lat: lone[2] + (Math.random() - 0.5) * 0.02 };
    return { country: it, ...samplePlace(it) };
  }
  const target = Math.random() * it.pop;
  let a = it.s, b = it.e - 1;
  while (a < b) { const mid = (a + b) >> 1; if (grid.placeCum[mid] > target) b = mid; else a = mid + 1; }
  const cell = grid.placeCells[a], x = cell % grid.w, y = (cell / grid.w) | 0;
  return {
    country: it.country, unit: it,
    lon: -180 + ((x + Math.random()) * 360) / grid.w,
    lat: 90 - ((y + Math.random()) * 180) / grid.h,
  };
}

// A spot on the open sea: a grid square outside every country, away from the polar ice, the Caspian and lakes.
let seaCells = null, landGeo = null;
function seaPoint() {
  const { w, h, ids } = grid;
  if (!seaCells) {
    const list = [];
    for (let y = Math.round((90 - 70) * 10); y < Math.round((90 + 60) * 10); y++) for (let x = 0; x < w; x++) if (!ids[y * w + x]) list.push(y * w + x);
    seaCells = Uint32Array.from(list);
  }
  for (let i = 0; i < 200; i++) {
    const cell = seaCells[(Math.random() * seaCells.length) | 0], x = cell % w, y = (cell / w) | 0;
    const lon = -180 + ((x + Math.random()) * 360) / w, lat = 90 - ((y + Math.random()) * 180) / h;
    if (Math.random() > Math.cos((lat * Math.PI) / 180)) continue; // squares shrink towards the poles
    if (lon > 46 && lon < 55.5 && lat > 36 && lat < 47.5) continue; // the Caspian
    if (landGeo && d3.geoContains(landGeo, [lon, lat])) continue; // a lake inside a country
    return { lon, lat };
  }
  return { lon: -30 + Math.random() * 10, lat: -10 + Math.random() * 20 }; // mid-Atlantic
}

// Where in the country is this birth? Weighted by where people actually live.
function samplePlace(c) {
  if (!c.units) { // no population data for this one: any point on its land
    const [lon, lat] = randomPointIn(c);
    return { lon, lat, unit: null };
  }
  let r = Math.random() * c.gridPop;
  let unit = c.units[c.units.length - 1];
  for (const u of c.units) { if ((r -= u.pop) <= 0) { unit = u; break; } }
  const target = Math.random() * unit.pop;
  let lo = unit.a, hi = unit.b - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (grid.cum[mid] > target) hi = mid; else lo = mid + 1;
  }
  const cell = grid.cells[lo], x = cell % grid.w, y = (cell / grid.w) | 0;
  return {
    lon: -180 + ((x + Math.random()) * 360) / grid.w,
    lat: 90 - ((y + Math.random()) * 180) / grid.h,
    unit: (grid.pidK && grid.places[grid.pidK[lo]]) || unit, // the city this spot belongs to
  };
}

// Cities over 15,000 people, bucketed by whole degree, to name where a dart landed.
const cityBuckets = new Map();
async function loadCities() {
  const { admin1, cities: list } = await fetch('data/cities.json', { cache: 'no-cache' }).then((r) => r.json());
  for (const c of list) {
    c[4] = c[4] && !WARD_NATIVE.test(c[4]) ? c[4] : null; // native-script name (not when it names a district: 桃園區)
    c[7] = c[5]; // the region's index, as data/region-axes.json keys it
    c[5] = c[5] >= 0 ? simpleName(admin1[c[5]]) : null; // state / province / prefecture
    const key = Math.floor(c[1]) * 1000 + Math.floor(c[2]);
    let b = cityBuckets.get(key);
    if (!b) cityBuckets.set(key, (b = []));
    b.push(c);
  }
}

// Closest city within ~80 km, leaning slightly towards bigger ones. Returns { name, km } or null.
function nearestCity(lon, lat) {
  const kLat = 111.2, kLon = 111.2 * Math.cos((lat * Math.PI) / 180);
  const span = Math.min(Math.ceil(80 / Math.max(kLon, 1)), 6);
  let best = null, bestScore = Infinity;
  for (let dx = -span; dx <= span; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const lx = ((Math.floor(lon) + dx + 540) % 360) - 180;
      const b = cityBuckets.get(lx * 1000 + Math.floor(lat) + dy);
      if (!b) continue;
      for (const c of b) {
        let dl = Math.abs(c[1] - lon);
        if (dl > 180) dl = 360 - dl;
        const km = Math.hypot(dl * kLon, (c[2] - lat) * kLat);
        const score = (km + 3) / c[3] ** 0.2;
        if (km < 80 && score < bestScore) { bestScore = score; best = { name: c[0], km, lon: c[1], lat: c[2], native: c[4] ?? null }; }
      }
    }
  }
  return best;
}

// A city's name with its own script alongside, where that is not Latin: "Tokyo 東京", "Cairo القاهرة".
const withNative = (name, native) => (native ? `${name} ${native}` : name);

// Estimated share of all births that fall in this choice (country births split by population).
const shareOf = (c, unit) => (c.births / total) * (unit ? unit.pop / c.gridPop : 1);

// ───────────────────────── scene ─────────────────────────

const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));

const scene = new THREE.Scene();
const FOV = 35;
const halfV = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 200);
let baseDist = 5, camDist = 5, camTarget = 5;
const HOME_DIR = new THREE.Vector3(0, 0, 1);
const camDir = HOME_DIR.clone(), camDirTarget = HOME_DIR.clone(); // where the camera sits around the globe
let handD = 2; // how far in front of the camera the waiting dart floats

scene.add(new THREE.AmbientLight(0xbfd0ff, 0.9));
const sun = new THREE.DirectionalLight(0xfff1dd, 2.4);
sun.position.set(-3, 2.5, 4);
scene.add(sun);

// stars
{
  const n = 2200, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(60 + Math.random() * 40);
    pos.set([v.x, v.y, v.z], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xcfd8ff, size: 0.22, transparent: true, opacity: 0.75 })));
}

const globe = new THREE.Group();
scene.add(globe);

const loader = new THREE.TextureLoader();
const loadTex = (url, srgb) => new Promise((res, rej) => loader.load(url, (t) => {
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  res(t);
}, undefined, rej));

// lon/lat (degrees) → unit vector in globe space. lon 0 faces +Z, east is +X, north is +Y.
function llToVec(lon, lat, r = 1) {
  const la = (lat * Math.PI) / 180, lo = (lon * Math.PI) / 180;
  return new THREE.Vector3(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)).multiplyScalar(r);
}

// atmosphere glow
globe.add(new THREE.Mesh(
  new THREE.SphereGeometry(1.16, 64, 48),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    vertexShader: 'varying vec3 vN; void main(){ vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 vN; void main(){ float i = pow(0.74 - dot(vN, vec3(0.0, 0.0, 1.0)), 3.2); gl_FragColor = vec4(0.36, 0.62, 1.0, 1.0) * i; }',
  }),
));

// ───────────────────────── borders + highlight overlay ─────────────────────────

const OW = Math.min(lowPower ? 2048 : 4096, renderer.capabilities.maxTextureSize), OH = OW / 2;
const overlayCanvas = document.createElement('canvas');
overlayCanvas.width = OW; overlayCanvas.height = OH;
const octx = overlayCanvas.getContext('2d');
const baseCanvas = document.createElement('canvas');
baseCanvas.width = OW; baseCanvas.height = OH;
const projection = d3.geoEquirectangular().scale(OW / (2 * Math.PI)).translate([OW / 2, OH / 2]);
const overlayTex = new THREE.CanvasTexture(overlayCanvas);
overlayTex.colorSpace = THREE.SRGBColorSpace;
overlayTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

const visitedCanvas = document.createElement('canvas'); // faint tint of everywhere you have been born
visitedCanvas.width = OW; visitedCanvas.height = OH;
const vctx = visitedCanvas.getContext('2d');
const visited = new Set();

// Paint one choice's cells (with a brighter rim) straight from the id raster.
function paintUnit(ctx, u, fill, edge) {
  const { w: gw, h: gh, ids, gid } = grid;
  const w = u.x1 - u.x0 + 1, h = u.y1 - u.y0 + 1;
  const img = new ImageData(w, h);
  const mine = u.pid ? (i) => grid.pid[i] === u.pid : (i) => gid[ids[i]] === u.gid;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (u.y0 + y) * gw + u.x0 + x;
      if (!mine(i)) continue;
      const rim = edge && (
        !mine(i - 1) || !mine(i + 1) ||
        (u.y0 + y > 0 && !mine(i - gw)) || (u.y0 + y < gh - 1 && !mine(i + gw)));
      img.data.set(rim ? edge : fill, (y * w + x) * 4);
    }
  }
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  tmp.getContext('2d').putImageData(img, 0, 0);
  const sx = OW / gw, sy = OH / gh;
  ctx.drawImage(tmp, u.x0 * sx, u.y0 * sy, w * sx, h * sy);
}

function paintPlace(ctx, country, unit, strong) {
  if (unit) {
    if (strong && unit.name && country.feature) { // show the whole country faintly around the province
      const path = d3.geoPath(projection, ctx);
      ctx.beginPath(); path(country.feature);
      ctx.fillStyle = 'rgba(255, 181, 71, 0.13)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 226, 170, 0.7)';
      ctx.lineWidth = OW / 2200;
      ctx.stroke();
    }
    // a city's catchment is only its populated cells, so it is painted without a rim
    paintUnit(ctx, unit, strong ? [255, 181, 71, unit.pid ? 150 : 120] : [255, 181, 71, 44], strong && !unit.pid ? [255, 232, 180, 245] : null);
  } else if (country.feature) {
    const path = d3.geoPath(projection, ctx);
    ctx.beginPath(); path(country.feature);
    ctx.fillStyle = strong ? 'rgba(255, 181, 71, 0.42)' : 'rgba(255, 181, 71, 0.16)';
    ctx.fill();
    if (strong) { ctx.strokeStyle = 'rgba(255, 226, 170, 0.95)'; ctx.lineWidth = OW / 1400; ctx.stroke(); }
  }
}

function markVisited(country, unit) {
  const key = unit ?? country;
  if (visited.has(key)) return;
  visited.add(key);
  paintPlace(vctx, country, unit, false);
}

// The highlighted city area, drawn on its own high-resolution patch of the globe as a smooth glow (the shared
// overlay has barely one pixel per cell, which looked blocky up close).
const glow = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
glow.renderOrder = 52;
glow.visible = false;
globe.add(glow);
const glowCanvas = document.createElement('canvas');
const glowTex = new THREE.CanvasTexture(glowCanvas);
glowTex.colorSpace = THREE.SRGBColorSpace;
glow.material.map = glowTex;

// Returns false when the area is too big for a patch (it wraps the globe); the caller then paints it the old way.
function showGlow(u) {
  const pad = 3, { w: gw, h: gh, pid } = grid;
  const x0 = Math.max(u.x0 - pad, 0), x1 = Math.min(u.x1 + pad, gw - 1), y0 = Math.max(u.y0 - pad, 0), y1 = Math.min(u.y1 + pad, gh - 1);
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const s = Math.min(14, Math.floor(1536 / Math.max(w, h))); // canvas pixels per 0.1° cell
  if (s < 2) return false;
  glowCanvas.width = w * s; glowCanvas.height = h * s;
  const ctx = glowCanvas.getContext('2d');
  ctx.clearRect(0, 0, glowCanvas.width, glowCanvas.height);
  // a soft blob per populated cell; overlapping blobs merge into one smooth shape
  const r = s * 1.45;
  const blob = document.createElement('canvas');
  blob.width = blob.height = Math.ceil(r * 2);
  const bx = blob.getContext('2d');
  const grad = bx.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,0.9)'); grad.addColorStop(0.45, 'rgba(255,255,255,0.55)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  bx.fillStyle = grad; bx.fillRect(0, 0, blob.width, blob.height);
  for (let y = u.y0; y <= u.y1; y++) {
    for (let x = u.x0; x <= u.x1; x++) {
      if (pid[y * gw + x] === u.pid) ctx.drawImage(blob, (x - x0 + 0.5) * s - r, (y - y0 + 0.5) * s - r);
    }
  }
  ctx.globalCompositeOperation = 'source-in'; // keep the shape, tint it amber
  ctx.fillStyle = 'rgba(255, 186, 82, 0.62)';
  ctx.fillRect(0, 0, glowCanvas.width, glowCanvas.height);
  ctx.globalCompositeOperation = 'source-over';
  glowTex.dispose();
  glowTex.needsUpdate = true;
  // the patch of sphere it sits on
  const lon0 = -180 + x0 * (360 / gw), lon1 = -180 + (x1 + 1) * (360 / gw), lat0 = 90 - y0 * (180 / gh), lat1 = 90 - (y1 + 1) * (180 / gh);
  const nx = Math.min(48, Math.max(2, w)), ny = Math.min(48, Math.max(2, h));
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const v = llToVec(lon0 + ((lon1 - lon0) * i) / nx, lat0 + ((lat1 - lat0) * j) / ny, 1.0026);
      pos.push(v.x, v.y, v.z);
      uv.push(i / nx, 1 - j / ny);
    }
  }
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  glow.geometry.dispose();
  glow.geometry = new THREE.BufferGeometry();
  glow.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  glow.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  glow.geometry.setIndex(idx);
  glow.visible = true;
  return true;
}

function drawOverlay(country, unit) {
  octx.clearRect(0, 0, OW, OH);
  octx.drawImage(baseCanvas, 0, 0);
  octx.drawImage(visitedCanvas, 0, 0);
  glow.visible = false;
  if (country && !(unit?.pid && showGlow(unit))) paintPlace(octx, country, unit, true);
  drawArea(octx);
  overlayTex.needsUpdate = true;
}
const redrawOverlay = () => drawOverlay(shown?.country ?? null, shown?.unit ?? null);

// The area in play (or the one being drawn). Its outline is real geometry on the globe, a ribbon kept a few
// pixels wide at any zoom, so it stays sharp close up; only the faint fill is painted into the overlay texture.
const areaLine = new THREE.Mesh(new THREE.BufferGeometry(),
  new THREE.MeshBasicMaterial({ color: 0x8fe0ff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }));
areaLine.renderOrder = 70;
areaLine.frustumCulled = false;
globe.add(areaLine);
const areaCorners = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({
  color: 0xdff6ff, size: 9 * renderer.getPixelRatio(), sizeAttenuation: false, depthWrite: false,
  map: (() => { // a round dot with a dark rim
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const cx = cv.getContext('2d');
    cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(16, 16, 13, 0, Math.PI * 2); cx.fill();
    cx.lineWidth = 3; cx.strokeStyle = 'rgba(8, 30, 44, 0.9)'; cx.stroke();
    return new THREE.CanvasTexture(cv);
  })(),
  alphaTest: 0.5,
}));
areaCorners.renderOrder = 71;
areaCorners.frustumCulled = false;
globe.add(areaCorners);
let areaPath = [], areaWidth = 0; // outline as unit vectors along great circles; ribbon width it was last built at

function syncArea() {
  const ring = drawing ? drawing.pts : settings.area;
  areaPath = [];
  const corners = [];
  if (ring?.length) {
    const pts = ring.length > 2 ? [...ring, ring[0]] : ring;
    for (let i = 0; i + 1 < pts.length; i++) {
      const steps = Math.max(1, Math.ceil((d3.geoDistance(pts[i], pts[i + 1]) * 180) / Math.PI / 0.75));
      const at = d3.geoInterpolate(pts[i], pts[i + 1]);
      for (let k = i ? 1 : 0; k <= steps; k++) { const [lon, lat] = at(k / steps); areaPath.push(llToVec(lon, lat)); }
    }
    if (drawing) for (const [lon, lat] of ring) { const v = llToVec(lon, lat, 1.0045); corners.push(v.x, v.y, v.z); }
  }
  areaCorners.geometry.dispose();
  areaCorners.geometry = new THREE.BufferGeometry();
  areaCorners.geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
  areaCorners.visible = corners.length > 0;
  areaWidth = 0; // forces the ribbon to be rebuilt on the next frame
}

const ribA = new THREE.Vector3(), ribB = new THREE.Vector3();
function buildAreaRibbon(width) {
  areaWidth = width;
  const n = areaPath.length, pos = [], idx = [];
  for (let i = 0; i < n; i++) {
    const p = areaPath[i];
    ribA.copy(areaPath[Math.min(i + 1, n - 1)]).sub(areaPath[Math.max(i - 1, 0)]); // along the line
    ribB.crossVectors(p, ribA).normalize().multiplyScalar(width / 2);               // across it, on the surface
    pos.push(p.x * 1.004 + ribB.x, p.y * 1.004 + ribB.y, p.z * 1.004 + ribB.z, p.x * 1.004 - ribB.x, p.y * 1.004 - ribB.y, p.z * 1.004 - ribB.z);
    if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  areaLine.geometry.dispose();
  areaLine.geometry = new THREE.BufferGeometry();
  areaLine.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  areaLine.geometry.setIndex(idx);
  areaLine.visible = n > 1;
}

function drawArea(ctx) {
  syncArea();
  if (drawing || !settings.area) return;
  ctx.beginPath();
  d3.geoPath(projection, ctx)(areaGeo(settings.area));
  ctx.fillStyle = 'rgba(120, 220, 255, 0.07)';
  ctx.fill();
}

// ───────────────────────── satellite tiles for close-up views ─────────────────────────
// Below a certain height the globe texture runs out of pixels, so real map tiles (Web Mercator) are
// draped over the part of the globe the camera is looking at, at a level matching the zoom.

const TILE_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const TILE_START = 1.25;   // camera height (globe radii) below which tiles appear
const tileGroup = new THREE.Group();
globe.add(tileGroup);
const tiles = new Map();   // "z/x/y" → { mesh, z, ready, used }
const tileLoader = new THREE.TextureLoader();
tileLoader.setCrossOrigin('anonymous');
let tileClock = 0, tileLevel = -1;
let overlayMesh = null;
let borderMaterial = null; // country borders: needs the viewport size to keep its lines a constant width

function makeTile(z, x, y) {
  const n = 2 ** z, seg = z <= 4 ? 12 : z <= 6 ? 8 : 4, R = 1.0006;
  const pos = [], uv = [], idx = [];
  for (let j = 0; j <= seg; j++) {
    const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + j / seg)) / n)));
    for (let i = 0; i <= seg; i++) {
      const lon = ((x + i / seg) / n) * 2 * Math.PI - Math.PI;
      pos.push(R * Math.cos(lat) * Math.sin(lon), R * Math.sin(lat), R * Math.cos(lat) * Math.cos(lon));
      uv.push(i / seg, 1 - j / seg);
    }
  }
  for (let j = 0; j < seg; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = z;
  mesh.visible = false;
  const tile = { mesh, z, ready: false, used: 0 };
  tileLoader.load(TILE_URL(z, x, y), (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    mat.map = tex; mat.needsUpdate = true;
    mesh.visible = true;
    tile.ready = true;
  }, undefined, () => { tile.ready = true; tile.failed = true; }); // offline or no imagery here: stay on the base map
  tileGroup.add(mesh);
  return tile;
}

function dropTile(key) {
  const t = tiles.get(key);
  tileGroup.remove(t.mesh);
  t.mesh.geometry.dispose();
  t.mesh.material.map?.dispose();
  t.mesh.material.dispose();
  tiles.delete(key);
}

const tileCentre = new THREE.Vector3();
function updateTiles(dt) {
  const h = camDist - 1;
  // fade the whole layer in as the camera comes down
  const fade = THREE.MathUtils.clamp((TILE_START - h) / 0.3, 0, 1);
  for (const t of tiles.values()) {
    if (t.mesh.material.map) t.mesh.material.opacity = Math.min(t.mesh.material.opacity + dt * 4, fade);
  }
  if ((tileClock += dt) < 0.2) return;
  tileClock = 0;
  if (h > TILE_START || flight) return;

  tileCentre.copy(camDir).applyQuaternion(qTmp.copy(globe.quaternion).invert());
  const lat = Math.asin(THREE.MathUtils.clamp(tileCentre.y, -1, 1)), lon = Math.atan2(tileCentre.x, tileCentre.z);
  if (Math.abs(lat) > 1.4) return; // Web Mercator stops short of the poles
  const cosLat = Math.cos(lat);
  const wRad = Math.min(2 * h * halfV * camera.aspect, 2), hRad = Math.min(2 * h * halfV, 2); // ground in view
  const z = THREE.MathUtils.clamp(Math.round(Math.log2((2 * Math.PI * cosLat * (innerWidth / 256)) / wRad) + 0.35), 3, 16);
  const n = 2 ** z;
  const cx = ((lon + Math.PI) / (2 * Math.PI)) * n, cy = ((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2) * n;
  const perRad = n / (2 * Math.PI * cosLat);
  const rx = Math.min(Math.ceil((wRad * perRad) / 2) + 1, 6), ry = Math.min(Math.ceil((hRad * perRad) / 2) + 1, 5);
  const now = performance.now();
  let pending = 0;
  for (let ty = Math.max(Math.floor(cy) - ry, 0); ty <= Math.min(Math.floor(cy) + ry, n - 1); ty++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const tx = (((Math.floor(cx) + dx) % n) + n) % n, key = `${z}/${tx}/${ty}`;
      let t = tiles.get(key);
      if (!t) tiles.set(key, (t = makeTile(z, tx, ty)));
      t.used = now;
      if (!t.ready) pending++;
    }
  }
  tileLevel = z;
  // coarser/finer leftovers stay until the new level has arrived; then trim to a modest cache
  if (!pending) for (const [key, t] of tiles) if (t.z !== z) dropTile(key);
  if (tiles.size > 220) {
    const old = [...tiles].filter(([, t]) => t.used !== now).sort((a, b) => a[1].used - b[1].used);
    for (const [key] of old.slice(0, tiles.size - 220)) dropTile(key);
  }
}

// ───────────────────────── dart ─────────────────────────

// One merged, vertex-coloured mesh per dart (a single draw call), so thousands can stay in the globe.
const dartMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.55, roughness: 0.42, side: THREE.DoubleSide });
const dartGeometry = (() => {
  const along = (g) => g.rotateX(Math.PI / 2); // cylinder axis Y → Z, tip towards +Z
  const s = new THREE.Shape();
  s.moveTo(-0.3, 0); s.lineTo(-0.36, 0.055); s.lineTo(-0.47, 0.06); s.lineTo(-0.44, 0);
  s.lineTo(-0.47, -0.06); s.lineTo(-0.36, -0.055); s.closePath();
  const flightA = new THREE.ShapeGeometry(s).rotateY(-Math.PI / 2); // shape x → z
  const parts = [
    [along(new THREE.ConeGeometry(0.007, 0.1, 12)).translate(0, 0, -0.05), 0xdfe4ea],            // steel tip
    [along(new THREE.CylinderGeometry(0.017, 0.013, 0.15, 16)).translate(0, 0, -0.175), 0xc9973f], // brass barrel
    [along(new THREE.CylinderGeometry(0.006, 0.008, 0.12, 10)).translate(0, 0, -0.31), 0x1b1d24],  // shaft
    [flightA, 0xff5a4d], [flightA.clone().rotateZ(Math.PI / 2), 0xff5a4d],                        // flights
  ];
  const pos = [], nor = [], col = [], c = new THREE.Color();
  for (const [g, hex] of parts) {
    const flat = g.toNonIndexed();
    pos.push(...flat.attributes.position.array);
    nor.push(...flat.attributes.normal.array);
    c.set(hex);
    for (let i = 0; i < flat.attributes.position.count; i++) col.push(c.r, c.g, c.b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geo;
})();

// Origin is the very tip; the dart points along +Z (so lookAt aims it).
function makeDart() {
  const dart = new THREE.Group();
  const inner = new THREE.Mesh(dartGeometry, dartMaterial);
  dart.add(inner);
  dart.userData.inner = inner;
  return dart;
}

// Darts by the hundred thousand: a simplified dart drawn as instances of one mesh, so there is no limit on how
// many lives can have one. The newest thrown darts stay full models (they wobble and animate); simulated lives
// and older thrown darts are these.
// The globe shows the latest LIVE_KEEP lives (fewer on phones); older dots and darts are overwritten in turn.
const LIVE_KEEP = Math.min(screen.width, screen.height) <= 760 || lowPower ? 30000 : 100000; // by screen: a hidden tab reports no width

const pins = (() => {
  const tri = [], col = [], c = new THREE.Color();
  const face = (hex, ...pts) => { c.set(hex); for (const p of pts) { tri.push(...p); col.push(c.r, c.g, c.b); } };
  const ring = (z, r) => [[r, 0, z], [0, r, z], [-r, 0, z], [0, -r, z]];
  const tube = (hex, z0, r0, z1, r1) => {
    const a = ring(z0, r0), b = ring(z1, r1);
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; face(hex, a[i], b[i], a[j]); face(hex, a[j], b[i], b[j]); }
  };
  tube(0xdfe4ea, 0, 0.0005, -0.1, 0.008);    // steel tip
  tube(0xc9973f, -0.1, 0.015, -0.25, 0.018); // brass barrel
  tube(0x1b1d24, -0.25, 0.007, -0.37, 0.006); // shaft
  for (const [ax, ay] of [[1, 0], [0, 1]]) { // two crossed flights
    const v = (z, s) => [ax * s, ay * s, z];
    face(0xff5a4d, v(-0.3, 0), v(-0.36, 0.055), v(-0.47, 0.06)); face(0xff5a4d, v(-0.3, 0), v(-0.47, 0.06), v(-0.44, 0));
    face(0xff5a4d, v(-0.3, 0), v(-0.44, 0), v(-0.47, -0.06)); face(0xff5a4d, v(-0.3, 0), v(-0.47, -0.06), v(-0.36, -0.055));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(tri, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geometry.computeVertexNormals();
  const size = { value: 0.42 }; // shared scale, set every frame from the zoom and how crowded the globe is
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSize = size;
    shader.vertexShader = `uniform float uSize;\n${shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed *= uSize;')}`;
  };
  let cap = 4096, count = 0, head = 0, mesh = null, shown = true;
  const refs = []; // per dart: a life's record, or the index of a simulated life
  const build = () => {
    const next = new THREE.InstancedMesh(geometry, material, cap);
    next.frustumCulled = false;
    next.count = count;
    if (mesh) { next.instanceMatrix.array.set(mesh.instanceMatrix.array); globe.remove(mesh); mesh.dispose(); }
    next.visible = shown;
    globe.add(next);
    mesh = next;
  };
  build();
  const m4 = new THREE.Matrix4(), quat = new THREE.Quaternion(), dir = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), Z = new THREE.Vector3(0, 0, 1);
  return {
    size, refs,
    get count() { return count; },
    get matrices() { return mesh.instanceMatrix.array; },
    set visible(v) { shown = v; mesh.visible = v; },
    add(p, ref) { // p: the landing point as a unit vector in globe space
      if (count === cap && cap < LIVE_KEEP) { cap = Math.min(cap * 2, LIVE_KEEP); build(); }
      const slot = count < cap ? count++ : head; // once full, the oldest dart makes way
      if (count === cap) head = (slot + 1) % cap;
      dir.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.55).sub(p).normalize(); // nose towards the centre, leaning a little
      m4.compose(p, quat.setFromUnitVectors(Z, dir), one);
      mesh.setMatrixAt(slot, m4);
      refs[slot] = ref;
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
    },
    clear() { count = 0; head = 0; mesh.count = 0; refs.length = 0; },
  };
})();

// Every landing point, as one cloud of round dots that keep their size on screen at any zoom: the latest
// LIVE_KEEP of them. Outlined while there are few; plain coloured circles once darts give way to dots.
const dots = (() => {
  let cap = 4096, count = 0, head = 0;
  const disc = (outline) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const cx = cv.getContext('2d');
    cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(16, 16, 14, 0, Math.PI * 2); cx.fill();
    if (outline) { cx.lineWidth = 3; cx.strokeStyle = 'rgba(20, 16, 10, 0.9)'; cx.stroke(); }
    return new THREE.CanvasTexture(cv);
  };
  const outlined = disc(true), plain = disc(false);
  const material = new THREE.PointsMaterial({
    size: 7 * renderer.getPixelRatio(), sizeAttenuation: false, vertexColors: true, map: outlined, alphaTest: 0.5,
  });
  // 7 px each while there are few; down to 2 px when there are hundreds of thousands, so the map stays visible
  const dotSize = () => Math.min(7, Math.max(2, 7 * (400 / Math.max(count, 400)) ** 0.3)) * renderer.getPixelRatio();
  const geometry = new THREE.BufferGeometry();
  const alloc = () => {
    const old = geometry.attributes;
    const pos = new Float32Array(cap * 3), col = new Float32Array(cap * 3);
    if (old.position) { pos.set(old.position.array); col.set(old.color.array); }
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  };
  alloc();
  geometry.setDrawRange(0, 0);
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  globe.add(points);
  return {
    add(p, color) {
      if (count === cap && cap < LIVE_KEEP) { cap = Math.min(cap * 2, LIVE_KEEP); alloc(); }
      const slot = count < cap ? count++ : head; // once full, the oldest dot makes way
      if (count === cap) head = (slot + 1) % cap;
      geometry.attributes.position.setXYZ(slot, p.x * 1.004, p.y * 1.004, p.z * 1.004);
      geometry.attributes.color.setXYZ(slot, color.r, color.g, color.b);
      geometry.attributes.position.needsUpdate = geometry.attributes.color.needsUpdate = true;
      geometry.setDrawRange(0, count);
      material.size = dotSize();
    },
    set plain(v) { const map = v ? plain : outlined; if (material.map !== map) { material.map = map; material.needsUpdate = true; } },
    clear() { count = 0; head = 0; geometry.setDrawRange(0, 0); material.size = dotSize(); },
  };
})();

// ───────────────────────── state ─────────────────────────

const Y_AXIS = new THREE.Vector3(0, 1, 0), X_AXIS = new THREE.Vector3(1, 0, 0);
const qTmp = new THREE.Quaternion(), qCam = new THREE.Quaternion(), aimPoint = new THREE.Vector3();
const rotY = (a) => new THREE.Quaternion().setFromAxisAngle(Y_AXIS, a);
const finite3 = (v) => Number.isFinite(v.x + v.y + v.z);

const IDLE_SPIN = reducedMotion ? 0.08 : 0.35; // rad/s
let autoSpin = true;
let flight = null;         // active throw
let handDart = null;       // dart waiting to be thrown
let handDelay = 0;         // seconds until a new dart appears in hand
let aiming = null;         // pointer state while holding the dart
let rotating = null;       // pointer state while dragging the globe
let busy = false;          // ×10 run in progress
const hand = new THREE.Vector3();
const landed = [];         // darts stuck in the globe
const rings = [];          // impact pulses
const wobbles = [];        // darts still quivering
let shake = null;
let lives = 0;
const tally = new Map();
// Lives simulated by "roll until" that were not kept as darts: they still count in the totals.
const sim = { tiers: {}, sum: 0, rated: 0 };

globe.quaternion.copy(rotY(-1.2)).premultiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, 0.28));

function spawnHandDart() {
  handDart = makeDart();
  handDart.position.set(hand.x, hand.y - 0.6, hand.z);
  scene.add(handDart);
}

// Rotation that carries globe-space point p to world direction d while keeping north "up" there.
function alignQuat(p, d) {
  const frame = (v) => {
    const east = new THREE.Vector3().crossVectors(Y_AXIS, v);
    if (east.lengthSq() < 1e-8) east.set(1, 0, 0);
    east.normalize();
    return new THREE.Matrix4().makeBasis(east, new THREE.Vector3().crossVectors(v, east), v);
  };
  const m = frame(d).multiply(frame(p).transpose());
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

// ───────────────────────── screen helpers ─────────────────────────

const raycaster = new THREE.Raycaster();
const unitSphere = new THREE.Sphere(new THREE.Vector3(), 1);
const ndc = new THREE.Vector2();

let viewShift = 0; // px the globe's centre is moved up from the middle of the screen
function globeScreen() {
  const cx = innerWidth / 2, cy = innerHeight / 2 - viewShift;
  const r = (Math.tan(Math.asin(1 / camDist)) / halfV) * (innerHeight / 2);
  return { cx, cy, r };
}

// Screen point → world direction on the globe's near side (clamped onto the disc if it misses).
function aimToDir(x, y) {
  const { cx, cy, r } = globeScreen();
  let dx = x - cx, dy = y - cy;
  const len = Math.hypot(dx, dy), max = r * 0.86;
  if (len > max) { dx *= max / len; dy *= max / len; }
  ndc.set(((cx + dx) / innerWidth) * 2 - 1, -((cy + dy) / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.ray.intersectSphere(unitSphere, new THREE.Vector3());
  return (hit ?? new THREE.Vector3(0, 0, 1)).normalize();
}

function pointerToHandPlane(x, y) {
  ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const { origin, direction } = raycaster.ray;
  return origin.clone().addScaledVector(direction, handD / -direction.dot(camDir));
}

function dartScreenPos() {
  const v = (handDart ? handDart.position : hand).clone().project(camera);
  return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight };
}

// ───────────────────────── throwing ─────────────────────────

function throwDart(aim, { fast = false, birth = drawBirth(), tries = 0, beat = null, exact = false } = {}) {
  if (flight || drawing) return Promise.resolve();
  if (!birth) { $('hint').classList.remove('gone'); return Promise.resolve(); } // nothing in play: the hint says so
  if (!handDart) spawnHandDart();
  $('hint').classList.add('gone');
  $('card').hidden = true;
  for (const d of landed) d.userData.size = 0.42; // earlier darts shrink to pins

  const { country, lon, lat, unit } = birth;
  const p = llToVec(lon, lat);
  if (!aim) {
    const { cx, cy, r } = globeScreen();
    const a = Math.random() * Math.PI * 2, m = Math.sqrt(Math.random()) * 0.5 * r;
    aim = { x: cx + Math.cos(a) * m, y: cy + Math.sin(a) * m };
  }

  const quick = fast || reducedMotion;
  const T = fast ? 0.42 : reducedMotion ? 0.7 : 1.2;
  // Aim is read against the pulled-back front view, which the camera returns to during the flight.
  const cur = globeScreen();
  const ox = (aim.x - cur.cx) / cur.r, oy = (aim.y - cur.cy) / cur.r;
  camTarget = baseDist;
  camDirTarget.copy(HOME_DIR);
  if (quick) { camDist = baseDist; camDir.copy(HOME_DIR); }
  const keepDist = camDist;
  camDist = baseDist;
  camera.position.set(0, 0, baseDist);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const home = globeScreen();
  const d = aimToDir(home.cx + ox * home.r, home.cy + oy * home.r);
  if (!finite3(d)) d.set(0, 0, 1); // no usable aim (window had no size): straight at the middle
  camDist = keepDist;
  const qEnd = alignQuat(p, d);

  // Whirl: the globe spins about the vertical axis by roughly `turns` and settles exactly on qEnd.
  // Pick the amount of spin that needs the least extra tumbling to get there.
  const baseA = quick ? Math.PI * 0.6 : Math.PI * 2.6;
  const qStart = globe.quaternion.clone();
  let A = baseA, best = Infinity;
  for (let i = 0; i < 48; i++) {
    const a = baseA + (i / 48) * Math.PI * 2;
    const ang = qTmp.copy(qStart).premultiply(rotY(a)).angleTo(qEnd);
    if (ang < best) { best = ang; A = a; }
  }
  const qA = qStart.clone().premultiply(rotY(A));

  const dart = handDart;
  handDart = null;
  dart.userData.from = dart.scale.x;
  dart.userData.to = fast ? 0.6 : 1;
  const start = dart.position.clone();
  const end = d.clone();
  const ctrl = end.clone().addScaledVector(d, 0.95).add(new THREE.Vector3(0, -0.42, 0)); // rises into the globe from below

  return new Promise((resolve) => {
    flight = {
      t: 0, T, A, qA, qEnd, dart, start, ctrl, end, d, p, country, unit, lon, lat, fast, resolve, tries, beat, exact,
      v0: (autoSpin ? IDLE_SPIN : 0) * T, v1: 0.28 * A,
    };
  });
}

const bez = new THREE.Vector3(), tan = new THREE.Vector3();
function stepFlight(dt) {
  const f = flight;
  f.t += dt;
  const u = Math.min(f.t / f.T, 1);

  // globe: Hermite-eased spin angle (ends at 0) on top of a slerp onto the final pose
  const u2 = u * u, u3 = u2 * u;
  const phi = (2 * u3 - 3 * u2 + 1) * -f.A + (u3 - 2 * u2 + u) * f.v0 + (u3 - u2) * f.v1;
  const e = u2 * (3 - 2 * u);
  globe.quaternion.copy(f.qA).slerp(f.qEnd, e).premultiply(rotY(phi));

  // dart: quadratic Bézier from the hand to the impact point, nose along the tangent
  const k = u * (0.55 + 0.45 * u), ik = 1 - k;
  bez.copy(f.start).multiplyScalar(ik * ik).addScaledVector(f.ctrl, 2 * ik * k).addScaledVector(f.end, k * k);
  tan.copy(f.ctrl).sub(f.start).multiplyScalar(ik).addScaledVector(tan.clone().copy(f.end).sub(f.ctrl), k);
  f.dart.position.copy(bez);
  f.dart.lookAt(bez.clone().add(tan));
  f.dart.rotateZ(f.t * 14);
  f.dart.scale.setScalar(f.dart.userData.from + (f.dart.userData.to - f.dart.userData.from) * Math.min(u * 3, 1));

  if (u >= 1) land(f);
}

// Impact pulse + glowing dot at the birthplace, in the colour of the pull's rarity.
function addImpact(res, p, dart) {
  const normal = p.clone();
  const color = new THREE.Color(res.tier?.color ?? '#ffb547');
  dots.add(normal, color);
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.022, 0.027, 40),
    new THREE.MeshBasicMaterial({ color, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
  );
  ring.position.copy(normal).multiplyScalar(1.006);
  ring.lookAt(normal.clone().multiplyScalar(2));
  ring.renderOrder = 60;
  globe.add(ring);
  rings.push({ mesh: ring, t: 0, k: landed.length > 20 ? 0.6 : 1 }); // smaller still in a crowd
}

const DOTS_ONLY_ABOVE = 1000; // more lives than this on the globe: no darts, only plain dots
const MAX_DARTS = 600; // full dart models kept; older ones turn into the simplified kind, so none ever disappears
function keepDart(dart) {
  landed.push(dart);
  if (landed.length > MAX_DARTS) {
    const old = landed.shift();
    globe.remove(old);
    if (old.userData.res) pins.add(old.userData.res.p, old.userData.res);
  }
}

// Big rolls: every dart is thrown at once and flies its own curve to its own birthplace. The globe holds still
// while they are in the air; darts bound for the far side swing out wide and come down behind it.
const volley = [];
let volleyDone = null;
const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();

function launchVolley(n) {
  const pulls = new Array(n);
  globe.updateMatrixWorld(true);
  // where the darts leave from: a spread around the hand, as the pulled-back camera sees it
  const handHome = new THREE.Vector3(0, -0.68 * 2 * halfV, baseDist - 2);
  const spreadX = 1.3 * halfV * Math.min(camera.aspect, 1.6);
  for (let i = 0; i < n; i++) {
    const { country, lon, lat, unit } = drawBirth();
    const p = llToVec(lon, lat);
    const end = p.clone().applyQuaternion(globe.quaternion);
    const start = handHome.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2 * spreadX, (Math.random() - 0.5) * 0.25, (Math.random() - 0.5) * 0.4));
    // 0 for a target facing the camera, 1 for one on the far side
    const back = THREE.MathUtils.clamp((0.35 - end.z) / 1.35, 0, 1);
    const side = new THREE.Vector3(end.x, end.y, 0);
    if (side.lengthSq() < 1e-4) side.set(Math.random() - 0.5, Math.random() - 0.5, 0);
    side.normalize();
    const above = end.clone().multiplyScalar(1.9 + 0.5 * back); // approach from straight above the target
    const c1 = start.clone().lerp(above, 0.5).multiplyScalar(1 - back)
      .add(side.multiplyScalar(2.5).add(new THREE.Vector3(0, 0, 0.9)).multiplyScalar(back));
    const dart = makeDart();
    dart.position.copy(start);
    dart.scale.setScalar(n > 20 ? 0.36 : 0.6); // a big volley uses smaller darts
    dart.visible = false;
    scene.add(dart);
    volley.push({
      i, dart, start, c1, c2: above, end, p, country, unit, lon, lat, pulls,
      t: -(reducedMotion ? 0 : i * Math.min(0.02, 1.4 / n)),         // a ripple, not a queue
      T: reducedMotion ? 0.05 : 0.95 + Math.random() * 0.35 + 0.35 * back,
    });
  }
  return new Promise((resolve) => { volleyDone = () => resolve(pulls); });
}

function stepVolley(dt) {
  for (let j = volley.length - 1; j >= 0; j--) {
    const v = volley[j];
    v.t += dt;
    if (v.t < 0) continue;
    v.dart.visible = true;
    const u = Math.min(v.t / v.T, 1), k = u * (0.55 + 0.45 * u), ik = 1 - k;
    // cubic Bézier and its tangent
    v.dart.position.copy(v.start).multiplyScalar(ik * ik * ik).addScaledVector(v.c1, 3 * ik * ik * k)
      .addScaledVector(v.c2, 3 * ik * k * k).addScaledVector(v.end, k * k * k);
    vA.copy(v.c1).sub(v.start).multiplyScalar(ik * ik);
    vB.copy(v.c2).sub(v.c1).multiplyScalar(2 * ik * k);
    vC.copy(v.end).sub(v.c2).multiplyScalar(k * k);
    v.dart.lookAt(vA.add(vB).add(vC).add(v.dart.position));
    v.dart.rotateZ(v.t * 14);
    if (u < 1) continue;
    // landed
    volley.splice(j, 1);
    v.dart.position.copy(v.end);
    v.dart.lookAt(vA.copy(v.end).multiplyScalar(2).sub(v.c2));
    globe.attach(v.dart);
    v.dart.translateZ(0.03);
    v.dart.userData.size = 0.5;
    keepDart(v.dart);
    wobbles.push({ inner: v.dart.userData.inner, t: 0 });
    const res = addResult(v, true);
    v.dart.userData.res = res;
    v.pulls[v.i] = res;
    addImpact(res, v.p, v.dart);
    markVisited(v.country, v.unit);
    if (volley.length % 8 === 0) renderStats(res);
    if (!volley.length && volleyDone) { const done = volleyDone; volleyDone = null; done(); }
  }
}

function land(f) {
  flight = null;
  autoSpin = false;
  globe.quaternion.copy(f.qEnd);
  globe.updateMatrixWorld(true);

  const dart = f.dart;
  dart.position.copy(f.end);
  dart.lookAt(f.end.clone().multiplyScalar(2).sub(f.ctrl)); // keep the angle it arrived at
  globe.attach(dart);
  dart.translateZ(0.03);
  dart.userData.size = f.fast ? 0.6 : 1;
  keepDart(dart);
  wobbles.push({ inner: dart.userData.inner, t: 0 });

  const res = addResult(f);
  dart.userData.res = res;

  addImpact(res, f.p, dart);
  shake = { dir: f.d.clone(), t: 0 };

  markVisited(f.country, f.unit);
  if (f.fast) { drawOverlay(f.country, f.unit); spawnHandDart(); }
  else { focusResult(res); handDelay = 0.55; }
  f.resolve(res);
}

// ───────────────────────── economy + rarity ─────────────────────────

const ECON = window.ECON_DATA ?? {};
// Rarity of a pull = the place's life score (0 to 100, see AXES). Each tier takes a fixed share of the world's
// births, best first (see setTierCutoffs; `min`, the score a tier starts at, is filled in once the data loads).
const TIERS = [
  // shares of births in the ratio 1 : 3 : 9 : 27 : 81
  { key: 'UR', stars: 5, color: '#ff7ad9', min: 100, share: 1 / 121 }, // the best 0.8% of births
  { key: 'SSR', stars: 4, color: '#ffc94a', min: 100, share: 3 / 121 },
  { key: 'SR', stars: 3, color: '#b88cff', min: 100, share: 9 / 121 },
  { key: 'R', stars: 2, color: '#5fb0ff', min: 100, share: 27 / 121 },
  { key: 'N', stars: 1, color: '#9aa3b2', min: 0 },                    // the remaining 67%
];
// Walk every place a dart can land from richest to poorest, adding up its share of the world's births, and put
// each tier's cut-off where its share of births is reached.
// Share of all births that land somewhere with a lower median wage than `wage` (0 to 1).
let beatWage = new Float64Array(0), beatBelow = new Float64Array(0);
function beatShare(wage) {
  let lo = 0, hi = beatWage.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (beatWage[mid] < wage) lo = mid + 1; else hi = mid; }
  return lo >= beatWage.length ? 1 : beatBelow[lo];
}
function setTierCutoffs() {
  const items = [];
  const seen = new Set();
  for (const p of grid.places) {
    if (!p || p.pop <= 0 || p.country.wealth == null) continue;
    seen.add(p.country);
    items.push([scoreOf(p.country, p), (p.country.births * p.pop) / p.country.gridPop]);
  }
  for (const c of countries) if (!seen.has(c) && c.wealth != null) items.push([scoreOf(c), c.births]);
  items.sort((a, b) => b[0] - a[0]);
  const all = items.reduce((t, it) => t + it[1], 0);
  let acc = 0, k = 0, goal = TIERS[0].share;
  for (const [score, births] of items) {
    acc += births / all;
    while (k < TIERS.length - 1 && acc >= goal) { TIERS[k].min = score; k++; goal += TIERS[k].share ?? 1; }
  }
  TIERS[TIERS.length - 1].min = 0;
  let acc2 = 0;
  // the same walk, kept for "beat x%": for each wage level, the share of births landing somewhere that pays less
  items.reverse();
  beatWage = Float64Array.from(items, (it) => it[0]);
  beatBelow = new Float64Array(items.length);
  let below = 0;
  for (let i = 0; i < items.length; i++) {
    if (i && items[i][0] > items[i - 1][0]) below = acc2;
    beatBelow[i] = below;
    acc2 += items[i][1] / all;
  }
  document.querySelector('.gacha-note').textContent = tr('gachaNote', {
    ur: pts(TIERS[0].min), ssr: pts(TIERS[1].min), sr: pts(TIERS[2].min), r: pts(TIERS[3].min),
  });
}
const tierColor = Object.fromEntries(TIERS.map((t) => [t.key, new THREE.Color(t.color)]));
tierColor.none = new THREE.Color('#ffb547');
let worldWealth = 0; // birth-weighted average of median income per person
const ratedCountries = [];
const QOL_LIKE = {
  TW: 'KR', HK: 'SG', MO: 'SG', PR: 'US', GU: 'US', VI: 'US', MP: 'US', AS: 'WS', TK: 'WS', YT: 'KM', EH: 'MA',
  RE: 'FR', GF: 'FR', GP: 'FR', MQ: 'FR', NC: 'FR', PF: 'FR', MF: 'FR', BL: 'FR', WF: 'FR', PM: 'FR',
  CW: 'NL', AW: 'NL', SX: 'NL', BQ: 'NL', JE: 'GB', GG: 'GB', IM: 'GB', KY: 'GB', GI: 'GB', BM: 'GB', SH: 'GB', FK: 'GB',
  FO: 'DK', GL: 'DK', LI: 'CH', AI: 'KN', MS: 'KN', CK: 'NZ', NU: 'NZ',
};
// Big-city bonus, for each country's largest city only: bigger cities pay more for the same work. Wages rise with city size to the power 0.05 (about
// 3.5% per doubling, a usual estimate), counted from a million people: 10 million gives +12%, 25 million +17%.
// US cities are whole metros (their suburbs are merged in), so they count the metro's people, not the core city's.
const bonusPop = (p) => (p.country.iso === 'US' ? Math.max(p.city[3], p.pop) : p.city[3]);
// Global cities: the world's most connected business centres pay and hold more than their size alone says. Tiers
// follow GaWC's 2024 world-city ranking (Alpha++, Alpha+, Alpha, Alpha-), as recalled: a rough list, not checked
// against the source. The bonus is the larger of this and the largest-city bonus.
const GLOBAL_CITY = Object.fromEntries([
  [1.4, ['London|GB', 'New York City|US']],
  [1.35, ['Hong Kong|HK', 'Singapore|SG', 'Shanghai|CN', 'Beijing|CN', 'Dubai|AE', 'Paris|FR', 'Tokyo|JP']],
  [1.2, ['Sydney|AU', 'Los Angeles|US', 'Toronto|CA', 'Mumbai|IN', 'Amsterdam|NL', 'Milan|IT', 'Frankfurt am Main|DE', 'Frankfurt|DE',
    'Mexico City|MX', 'São Paulo|BR', 'Chicago|US', 'Kuala Lumpur|MY', 'Madrid|ES', 'Moscow|RU', 'Jakarta|ID', 'Brussels|BE']],
  [1.1, ['San Francisco|US', 'San Jose|US', 'Seoul|KR', 'Zürich|CH', 'Warsaw|PL', 'Johannesburg|ZA', 'Melbourne|AU', 'Istanbul|TR',
    'Bangkok|TH', 'Stockholm|SE', 'Vienna|AT', 'Luxembourg|LU', 'Dublin|IE', 'Taipei|TW', 'Buenos Aires|AR', 'Riyadh|SA', 'Lisbon|PT',
    'Munich|DE', 'Shenzhen|CN', 'Guangzhou|CN', 'Washington|US', 'Boston|US', 'Houston|US', 'Dallas|US', 'Miami|US', 'Atlanta|US']],
].flatMap(([f, list]) => list.map((k) => [k, f])));
const cityBonusOf = (p) => (p?.city ? Math.max(1, (bonusPop(p) / 1e6) ** 0.05) : 1);
// The bonus also applies to wealth: big cities hold more of it.

// ── Life score: six axes, each 0 to 100, weighted: income 45%, wealth 35%, health 8%, and education, safety and
// freedom 4% each. A place's weakest axis counts a quarter and its second weakest half (see scoreFrom), so
// one bad figure (crime in a US city, freedom in China) does not sink an otherwise strong place. Income and wealth
// are the city's own; education and safety are regional where data/region-axes.json has the region (larger
// countries); health and freedom are national. (Inequality is not a factor.)
const AXES = [
  { key: 'income', w: 0.45 },     // median gross wage at US prices, with the city bonus: $1,000 = 0, $150,000 = 100 (log)
  { key: 'wealth', w: 0.35 },     // average wealth per adult, with the bonus: $1,000 = 0, $2 million = 100 (log)
  { key: 'health', w: 0.08 },     // life expectancy 50 = 0, 85 = 100, less a point per 10 of every 1,000 children dying by 5
  { key: 'edu', w: 0.04 },    // expected years of school by 18: 4 = 0, 14 = 100
  { key: 'safety', w: 0.04 }, // homicides per 100,000 people: 40 = 0, 0.2 = 100 (log)
  { key: 'freedom', w: 0.04 }, // voice and accountability, -2.5 = 0, 2.5 = 100
];
let regionAxes = {}; // iso -> admin-1 index -> { edu, hom }: the region's figure as a ratio to the country's
const clamp100 = (v) => Math.max(0, Math.min(100, v));
const logPts = (v, lo, hi) => clamp100((100 * Math.log(Math.max(v, 1e-9) / lo)) / Math.log(hi / lo));
const pts = (v) => fmt(v, 1);
// The axes for a place (or for a country as a whole, with no unit).
function axesOf(c, unit = null) {
  if (c.wealth == null) return null;
  const bonus = unit?.bonus ?? 1, ratio = unit?.ratio ?? 1;
  return [
    logPts(c.wealth * ratio * bonus, 1000, 150000),
    c.econ.aw != null ? logPts(c.econ.aw * ratio * bonus, 1000, 2e6) : 0,
    ...natAxes(c, unit?.city ? regionAxes[c.iso]?.[unit.city[7]] : null),
  ];
}
// Health, education, safety and freedom, with a region's own ratios where it has them.
function natAxes(c, reg) {
  const r = c.raw;
  return [
    clamp100(((r.life - 50) / 35) * 100 - r.u5 / 10),
    clamp100(((r.edu * (reg?.edu ?? 1) - 4) / 10) * 100),
    clamp100((100 * Math.log(40 / Math.max(r.hom * (reg?.hom ?? 1), 0.2))) / Math.log(40 / 0.2)),
    clamp100((r.va + 2.5) * 20),
  ];
}
const WEAK = [0.25, 0.5]; // how much the weakest and second-weakest axes count
function scoreFrom(ax) {
  if (!ax) return null;
  const w = AXES.map((a) => a.w);
  const order = ax.map((v, i) => i).sort((a, b) => ax[a] - ax[b]);
  WEAK.forEach((f, k) => { w[order[k]] *= f; });
  let t = 0, sum = 0;
  for (let i = 0; i < ax.length; i++) { t += w[i] * ax[i]; sum += w[i]; }
  return t / sum;
}
const scoreOf = (c, unit = null) => (unit?.axes ? unit.inc : scoreFrom(axesOf(c, unit)));
{
  for (const c of countries) {
    c.econ = ECON[c.iso] ?? {};
    c.pf = c.econ.pf || 1; // purchasing-power factor: a dollar there buys what this many dollars buy in the US
    c.wealth = c.econ.wage != null ? c.econ.wage * c.pf : null; // the wage at US prices
    if (c.wealth != null) ratedCountries.push(c);
  }
  // The national axes. Places without a figure borrow it from the country they live most like, else take the
  // world's middle value.
  const mid = (k) => { const v = countries.map((c) => c.econ[k]).filter((x) => x != null).sort((a, b) => a - b); return v[v.length >> 1]; };
  const KEYS = ['life', 'u5', 'edu', 'hom', 'va', 'gini'];
  const MID = Object.fromEntries(KEYS.map((k) => [k, mid(k)]));
  for (const c of countries) {
    const like = ECON[QOL_LIKE[c.iso]] ?? {};
    c.raw = Object.fromEntries(KEYS.map((k) => [k, c.econ[k] ?? like[k] ?? MID[k]]));
    c.life = c.raw.life;
  }
  ratedCountries.sort((x, y) => y.wealth - x.wealth);
  let richer = 0, sum = 0;
  for (const c of ratedCountries) {
    c.richerBefore = richer / total;
    richer += c.births;
    sum += (c.wealth / c.pf) * c.births; // the world average is shown in plain dollars
  }
  worldWealth = sum / richer;
}
// Share of newborns whose country spends more per person than this, and the tier that goes with it.
function richerShare(wealth) {
  const c = ratedCountries.find((k) => k.wealth <= wealth);
  return c ? c.richerBefore : 1;
}
const tierOf = (wealth) => (wealth == null ? null : TIERS.find((t) => wealth >= t.min));
const starsOf = (tier) => (tier ? '★'.repeat(tier.stars) : '☆');

const money = (n) => (n >= 10000 ? `$${shortFmt.format(n)}` : `$${fmt(Math.round(n))}`); // short: $1.4M, $12K
const usd = (n) => {
  if (n == null) return tr('na');
  return n >= 1e6 ? `$${compactFmt.format(n)}` : `$${fmt(Math.round(n))}`; // "$1.2 billion", "$12億"
};

// ───────────────────────── results, card, stats panel ─────────────────────────

// Flags are Twemoji images (flags/xx.svg): Windows has no flag emoji of its own.
function flagImg(iso) {
  const img = document.createElement('img');
  img.className = 'flag-img';
  img.src = `flags/${iso.toLowerCase()}.svg`;
  img.alt = '';
  img.decoding = 'async';
  return img;
}

function paceOf(births) {
  const secs = (365 * 86400) / births;
  if (secs < 1) return tr('paceSec', { n: fmt(1 / secs, 1) });
  if (secs < 90) return tr('paceS', { n: fmt(secs, secs < 10 ? 1 : 0) });
  if (secs < 5400) return tr('paceMin', { n: Math.round(secs / 60) });
  if (secs < 172800) return tr('paceH', { n: Math.round(secs / 3600) });
  if (secs < 86400 * 600) return tr('paceD', { n: Math.round(secs / 86400) });
  return tr('paceY', { n: fmt(secs / (86400 * 365), secs < 86400 * 365 * 10 ? 1 : 0) }); // rarer than once a year
}

const approx = (n) => {
  if (n >= 1e6) return compactFmt.format(n);
  const mag = 10 ** Math.max(Math.floor(Math.log10(Math.max(n, 1))) - 1, 0);
  return fmt(Math.round(n / mag) * mag);
};
const oneInText = (share) => { const x = 1 / share; return tr('oneIn', { n: x < 100 ? fmt(x, 1) : fmt(Math.round(x)) }); };
let maxShare = 0;
const results = [];
let shown = null; // the result currently on the card

// Each life's own wealth as an adult. The country's wealth among adults is taken as lognormal: its middle is the
// median wealth per adult, and its spread comes from the wealth Gini (for a lognormal, Gini = 2Φ(σ/√2) − 1, so
// σ = √2·Φ⁻¹((1 + G)/2)). A life's place in it is one draw from a normal distribution: `z`.
function probit(p) { // inverse of the normal CDF (Acklam's approximation)
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - 0.02425) return -probit(1 - p);
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
function normCdf(z) { // Φ(z), Abramowitz–Stegun
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989422804014327 * Math.exp(-z * z / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
}
const randNormal = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
function wealthSigma(c) {
  if (c.wSigma === undefined) c.wSigma = c.econ.aw && c.econ.wg ? Math.SQRT2 * probit((1 + Math.min(c.econ.wg, 99) / 100) / 2) : null;
  return c.wSigma;
}
// No country publishes wealth by city, so a city's average wealth is an estimate: the country's average scaled by
// the city's wage relative to the national wage (`local`). Each life is then drawn around its city's figure.
// The lognormal is placed so that its average is the published average wealth (its middle is then average / e^(σ²/2)).
const fortuneOf = (c, z, local = 1) => (wealthSigma(c) == null ? null : c.econ.aw * local * Math.exp(wealthSigma(c) * z - wealthSigma(c) ** 2 / 2));

// Everything the card and lists need to know about one life.
function makeRecord(f, n) {
  const c = f.country, unit = f.unit;
  const sub = unit?.name && unit.name !== c.name ? unit.name : null;
  const res = {
    n, country: c, unit, lon: f.lon, lat: f.lat, p: f.p.clone(),
    share: shareOf(c, unit),
    ratio: unit?.ratio ?? 1, // this place's GDP per person relative to the national average (spending is scaled the same way)
    axes: unit?.axes ?? axesOf(c, unit),
    wealth: scoreOf(c, unit),                                              // the life score: ranks and colours
    ppp: c.wealth != null ? c.wealth * (unit?.ratio ?? 1) : null,          // the wage at purchasing power
    bonus: unit?.bonus ?? 1,
    wage: c.wealth != null ? (c.wealth / c.pf) * (unit?.ratio ?? 1) : null, // in plain dollars: what is shown
    title: unit?.name ?? LONE_CITY[c.iso]?.[0] ?? cName(c),
    native: unit?.native ?? null, // the place's name in its own script, shown as a subtitle
    where: sub ? [unit.parent && plainName(unit.parent) !== plainName(sub) && unit.parent, cName(c)].filter(Boolean).join(' · ') : (!unit?.name && LONE_CITY[c.iso] ? cName(c) : ''),
    city: nearestCity(f.lon, f.lat),
    tries: f.tries || 0, beat: f.beat ?? null, exact: !!f.exact, // set when this life came from a "roll until"
    wz: f.wz ?? randNormal(), // where this life falls in its country's spread of wealth
  };
  res.fortune = fortuneOf(c, res.wz, res.ratio * res.bonus);
  res.tier = tierOf(res.wealth);
  return res;
}
function addResult(f, quiet) { // quiet: the caller refreshes the stats panel itself
  const res = makeRecord(f, ++lives);
  results.push(res);
  tally.set(f.country, (tally.get(f.country) ?? 0) + 1);
  if (!quiet) renderStats(res);
  return res;
}

// Lives simulated by "roll until": there can be hundreds of thousands, so they are kept as bare numbers (which
// city, where exactly, which life number) and only turned into full records when one is shown.
const simLives = { n: 0, cap: 0, pid: null, cidx: null, lon: null, lat: null, num: null, wz: null, cache: new Map(), rarest: -1, old: null };
function simPush(birth, lifeNo) {
  const S = simLives;
  if (S.n === S.cap) {
    const cap = Math.max(4096, S.cap * 2);
    const grow = (Type, old) => { const a = new Type(cap); if (old) a.set(old); return a; };
    S.pid = grow(Uint16Array, S.pid); S.cidx = grow(Uint16Array, S.cidx);
    S.lon = grow(Float32Array, S.lon); S.lat = grow(Float32Array, S.lat); S.num = grow(Float64Array, S.num); S.wz = grow(Float32Array, S.wz);
    S.cap = cap;
  }
  const i = S.n++;
  S.pid[i] = birth.unit?.pid ?? 0;
  S.cidx[i] = birth.country.rank - 1;
  S.lon[i] = birth.lon; S.lat[i] = birth.lat; S.num[i] = lifeNo; S.wz[i] = randNormal();
  if (S.rarest < 0 || birth.country.births < countries[S.cidx[S.rarest]].births) S.rarest = i;
  return i;
}
// Only the latest SIM_KEEP simulated lives are kept, for the history and on the globe: older ones make room (they
// stay counted in the totals).
const SIM_KEEP = LIVE_KEEP;
function simMakeRoom(k) {
  const S = simLives, drop = S.n + k - SIM_KEEP;
  if (drop <= 0) return;
  if (S.rarest >= 0 && S.rarest < drop) { // remember the rarest country seen, even once its life is dropped
    const r = simRecord(S.rarest);
    if (!S.old || r.country.births < S.old.country.births) S.old = r;
  }
  for (const a of [S.pid, S.cidx, S.lon, S.lat, S.num, S.wz]) a.copyWithin(0, drop, S.n);
  S.n -= drop;
  S.cache.clear();
  S.rarest = -1;
  for (let i = 0; i < S.n; i++) if (S.rarest < 0 || countries[S.cidx[i]].births < countries[S.cidx[S.rarest]].births) S.rarest = i;
  const refs = pins.refs; // darts of dropped lives stay in the globe but no longer open a card
  for (let i = 0; i < refs.length; i++) if (typeof refs[i] === 'number') refs[i] = refs[i] >= drop ? refs[i] - drop : -1;
}
const simWealth = (i) => (simLives.pid[i] ? grid.places[simLives.pid[i]].inc : scoreOf(countries[simLives.cidx[i]]));
const simFortune = (i) => fortuneOf(countries[simLives.cidx[i]], simLives.wz[i], simLives.pid[i] ? grid.places[simLives.pid[i]].ratio * grid.places[simLives.pid[i]].bonus : 1) ?? -1;
const simShare = (i) => shareOf(countries[simLives.cidx[i]], simLives.pid[i] ? grid.places[simLives.pid[i]] : null);
function simRecord(i) {
  let res = simLives.cache.get(i);
  if (!res) {
    const lon = simLives.lon[i], lat = simLives.lat[i];
    res = makeRecord({ country: countries[simLives.cidx[i]], unit: simLives.pid[i] ? grid.places[simLives.pid[i]] : null, lon, lat, p: llToVec(lon, lat), wz: simLives.wz[i] }, simLives.num[i]);
    simLives.cache.set(i, res);
  }
  return res;
}

// The top `k` lives by a score, over the thrown ones and the simulated ones alike, best first.
function topLives(k, ofRecord, ofSim) {
  const best = []; // { s, ref } sorted by s descending; ref is a record or a simulated life's index
  const offer = (s, ref) => {
    if (best.length === k && s <= best[k - 1].s) return;
    let lo = 0, hi = best.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (best[mid].s >= s) lo = mid + 1; else hi = mid; }
    best.splice(lo, 0, { s, ref });
    if (best.length > k) best.pop();
  };
  for (let i = results.length - 1; i >= 0; i--) offer(ofRecord(results[i]), results[i]);
  for (let i = simLives.n - 1; i >= 0; i--) offer(ofSim(i), i);
  return best.map((e) => (typeof e.ref === 'number' ? simRecord(e.ref) : e.ref));
}

// Find the city's English Wikipedia article by looking for pages located right at the city.
const wikiCache = new Map();
// The city a result is about: the one in its title, else the nearest one to the landing spot.
function cityOf(res) {
  const c = res.unit?.city ?? (!res.unit?.name ? LONE_CITY[res.country.iso] : null);
  return c ? { name: c[0], lon: c[1], lat: c[2] } : res.city;
}
function wikiSearchUrl(city, country) {
  return `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(`${city.name} ${country.name}`)}`;
}
async function wikiUrl(city, country) {
  const key = `${city.name}|${city.lon}|${city.lat}`;
  if (wikiCache.has(key)) return wikiCache.get(key);
  let url = wikiSearchUrl(city, country);
  try {
    const api = `https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${city.lat}%7C${city.lon}&gsradius=10000&gslimit=100&format=json&origin=*`;
    const hits = (await (await fetch(api)).json()).query.geosearch;
    const norm = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const n = norm(city.name);
    const hit = hits.find((h) => norm(h.title) === n) ?? hits.find((h) => norm(h.title).startsWith(`${n},`))
      ?? hits.find((h) => norm(h.title).startsWith(`${n} (`)) ?? hits.find((h) => norm(h.title).startsWith(`${n} `));
    if (hit) url = `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`;
  } catch { /* offline: keep the search link */ }
  wikiCache.set(key, url);
  return url;
}

// Sharing: opens X's own compose window with the text filled in; nothing is posted without the user.
const SITE_URL = 'https://reborn.ieb.app';
const flagEmoji = (iso) => iso === 'SEA' ? '🌊' : String.fromCodePoint(...[...iso].map((ch) => 0x1f1a5 + ch.charCodeAt(0)));
const placeText = (res) => `${flagEmoji(res.country.iso)} ${res.title}${res.where ? `, ${res.where.replace(' · ', ', ')}` : ''}`;
const shareUrl = (text) => `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(SITE_URL)}`;

function link(text, href, title) {
  const a = document.createElement('a');
  a.textContent = text; a.href = href; a.target = '_blank'; a.rel = 'noopener';
  if (title) a.title = title;
  return a;
}

// The axes as a radar: the place filled in its tier colour, the country as a whole dashed behind it.
const SVGNS = 'http://www.w3.org/2000/svg';
function radarSvg(ax, base, color) {
  const W = 260, H = 178, cx = W / 2, cy = 92, R = 60, n = AXES.length;
  const el = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const at = (i, v) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / n; return [cx + Math.cos(a) * R * (v / 100), cy + Math.sin(a) * R * (v / 100)]; };
  const poly = (vals) => vals.map((v, i) => at(i, v).map((x) => x.toFixed(1)).join(',')).join(' ');
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'radar', role: 'img' });
  svg.setAttribute('aria-label', AXES.map((a, i) => `${tr(`ax_${a.key}`)} ${Math.round(ax[i])}`).join(', '));
  for (const r of [25, 50, 75, 100]) svg.append(el('polygon', { points: poly(AXES.map(() => r)), class: 'radar-grid' }));
  for (let i = 0; i < n; i++) { const [x, y] = at(i, 100); svg.append(el('line', { x1: cx, y1: cy, x2: x, y2: y, class: 'radar-grid' })); }
  if (base) svg.append(el('polygon', { points: poly(base), class: 'radar-base' }));
  svg.append(el('polygon', { points: poly(ax), fill: color, 'fill-opacity': 0.28, stroke: color, 'stroke-width': 1.6 }));
  AXES.forEach((a, i) => {
    const [x, y] = at(i, 122), cos = Math.cos(-Math.PI / 2 + (i * 2 * Math.PI) / n);
    const t = el('text', { x: x.toFixed(1), y: (y + 3).toFixed(1), 'text-anchor': Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end', class: 'radar-label' });
    t.textContent = `${tr(`ax_${a.key}`)} `;
    const v = el('tspan', { class: 'radar-value' });
    v.textContent = Math.round(ax[i]);
    t.append(v);
    svg.append(t);
  });
  if (base) { const t = el('text', { x: W - 2, y: H - 2, 'text-anchor': 'end', class: 'radar-note' }); t.textContent = tr('radarBase'); svg.append(t); }
  return svg;
}

function showCard(res) {
  shown = res;
  const c = res.country, unit = res.unit, e = c.econ;
  const card = $('card');
  card.dataset.tier = res.tier?.key ?? 'none';
  $('card-kicker').textContent = tr('kicker', { n: fmt(res.n) });
  $('card-tier').textContent = res.tier ? `${starsOf(res.tier)} ${res.tier.key}` : tr('unrated');
  $('card-tier').title = res.tier
    ? tr('tierTip', { tier: tr(`tier_${res.tier.key}`), pct: fmt((1 - beatShare(res.wealth)) * 100, 1 - beatShare(res.wealth) < 0.1 ? 1 : 0) })
    : tr('tierNone');
  $('card-flag').replaceChildren(flagImg(c.iso));
  $('card-name').textContent = res.title;
  $('card-native').textContent = res.native ?? '';
  $('card-native').hidden = !res.native;
  $('card-sub').textContent = res.where;
  $('card-sub').hidden = !res.where;
  const pct = res.share * 100;
  const pctEl = document.createElement('b');
  const beat = res.wealth != null ? beatShare(res.wealth) * 100 : null; // % of all births landing somewhere that pays less
  if (beat != null) {
    pctEl.textContent = `${beat > 99.9 ? fmt(Math.min(beat, 99.99), 2) : fmt(beat, 1)}%`;
    $('card-odds-text').replaceChildren(...trParts('beatPct', { pct: pctEl }), ' · ', oneInText(res.share));
  } else {
    pctEl.textContent = pct >= 0.1 ? `${fmt(pct, 2)}%` : `${Number(pct.toPrecision(2)).toLocaleString(NUM_LOCALE, { maximumSignificantDigits: 2 })}%`;
    $('card-odds-text').replaceChildren(...trParts('ofAll', { pct: pctEl }), ' · ', oneInText(res.share));
  }
  $('card-odds-text').title = tr('ofAll', { pct: `${pct >= 0.1 ? fmt(pct, 2) : Number(pct.toPrecision(2)).toLocaleString(NUM_LOCALE, { maximumSignificantDigits: 2 })}%` });
  $('odds-fill').style.width = `${beat ?? Math.min(Math.sqrt(res.share / maxShare), 1) * 100}%`;

  const people = unit ? unit.pop : c.gridPop;
  const na = tr('na'), country = cName(c);
  const rows = unit?.name
    ? [[tr('birthsHere'), `≈ ${approx(c.births * unit.pop / c.gridPop)}`], [tr('peopleHere'), `≈ ${approx(unit.shownPop ?? unit.pop)}`]]
    : [[tr('birthsIn', { year }), c.births < 1 ? fmt(c.births, 2) : fmt(c.births)], [tr('pace'), paceOf(c.births)]];
  const local = res.ratio !== 1; // we have a regional GDP estimate for this place
  const rough = local || c.econ.wageEst ? '≈ ' : ''; // scaled locally, or the national figure is itself an estimate
  rows.push(
    [tr(rough ? 'medianWageEst' : 'medianWage'), res.wealth != null ? tr('perYear', { amount: `${rough}${usd(res.wage)}` }) : na],
    [tr('wagePpp'), res.ppp != null ? `≈ ${usd(res.ppp)}` : na],
    ...(res.bonus > 1 ? [[tr('cityBonus'), `+${fmt((res.bonus - 1) * 100, 0)}% · ${tr('nPeople', { n: approx(bonusPop(res.unit)) })}`]] : []),
    ...(res.wealth != null ? [[tr('scoreLabel'), `${pts(res.wealth)} / 100`]] : []),
    local ? [tr('avgOf', { country }), `${c.econ.wageEst ? '≈ ' : ''}${usd(c.wealth / c.pf)}`]
      : [tr('spend'), e.hh != null ? `${c.econ.est ? '≈ ' : ''}${usd(e.hh)}` : na],
    [tr(local || c.econ.medEst ? 'medianIncomeEst' : 'medianIncome'), e.med != null ? tr('perYear', { amount: `${local || c.econ.medEst ? '≈ ' : ''}${usd(e.med * res.ratio)}` }) : na],
    [tr(local || c.econ.incEst ? 'incomeEst' : 'income'), e.inc != null ? tr('perYear', { amount: `${local || c.econ.incEst ? '≈ ' : ''}${usd(e.inc * res.ratio)}` }) : na],
    [tr(local ? 'gdpHere' : 'gdp'), e.gdp != null ? `${local || c.econ.est === 2 ? '≈ ' : ''}${usd(e.gdp * res.ratio)}` : na],
  );
  if (res.fortune != null) rows.push([tr('yourWealth'), `${usd(res.fortune)} · ${tr('richerThan', { pct: fmt(Math.min(normCdf(res.wz) * 100, 99.9), 1) })}`]);
  if (e.aw != null) rows.push([tr('avgWealth'), `${local || e.wEst ? '≈ ' : ''}${usd(e.aw * res.ratio * res.bonus)}`]); // estimated for a city, with the big-city bonus
  rows.push(
    [tr('life'), e.life != null ? tr('years', { n: fmt(e.life, 1) }) : na],
    [tr('reach5'), e.u5 != null ? `${fmt(100 - e.u5 / 10, 1)}%` : na],
    unit?.rank ?? c.entry?.rank ? [tr('cityRank'), tr('rankOf', { rank: fmt(unit?.rank ?? c.entry.rank), total: fmt(ranking.length) })]
      : unit?.name ? [tr('allOf', { country }), tr('nBirths', { n: fmt(c.births) })]
      : [tr('rankBirths'), tr('rankOf', { rank: c.rank, total: countries.length })],
  );
  $('card-brief').textContent = [
    res.wealth != null && `${rough}${usd(res.wage)}`,
    e.life != null && tr('briefLife', { n: e.life.toFixed(0) }),
  ].filter(Boolean).join(' · ');
  const dl = $('card-stats');
  dl.textContent = '';
  $('card-radar').replaceChildren(...(res.axes ? [radarSvg(res.axes, unit ? axesOf(c) : null, res.tier?.color ?? '#ffb547')] : []));
  for (const [label, value] of rows) {
    const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label; dd.textContent = value;
    div.append(dt, dd); dl.append(div);
  }
  // where exactly: nearest city (→ Wikipedia) and the spot itself (→ map)
  // links: the city's Wikipedia article, and the exact landing spot on a map
  const { lat, lon } = res, city = cityOf(res);
  const coords = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
  const osm = `https://www.openstreetmap.org/?mlat=${lat.toFixed(4)}&mlon=${lon.toFixed(4)}#map=9/${lat.toFixed(3)}/${lon.toFixed(3)}`;
  const spot = $('card-spot');
  spot.textContent = '';
  if (city) {
    const a = link(tr('wiki'), wikiSearchUrl(city, c), tr('wikiTitle', { city: city.name }));
    spot.append(a, ' · ');
    wikiUrl(city, c).then((url) => { a.href = url; });
  }
  spot.append(link(tr('map'), osm, tr('osmTitle', { coords })), ' · ',
    link(tr('shareX'), shareUrl(tr('shareLife', { place: placeText(res), stars: starsOf(res.tier), amount: usd(res.wage) }))));
  if (res.wealth != null) {
    const again = link(tr('rollUntil'), '#');
    again.removeAttribute('target');
    again.addEventListener('click', (ev) => { ev.preventDefault(); rollUntilBetter(res.wealth, res.title); });
    spot.append(' · ', again);
  }
  $('card-beat').textContent = res.tries ? tr(res.exact ? (res.country.sea ? 'seaLine' : 'hereLine') : 'beatLine', { city: res.beat, tries: fmt(res.tries) }) : '';
  $('card-beat').hidden = !res.tries;
  card.hidden = true; void card.offsetWidth; card.hidden = false; // restart the entrance animation
}

// How close the camera goes: tight for a small district, wider for a big province.
function zoomDist(res) {
  const u = res.unit;
  let ext = 12;
  if (u?.city) { // wide enough to show both the landing spot and the city it belongs to
    const kLon = Math.cos((res.lat * Math.PI) / 180);
    let dl = Math.abs(u.city[1] - res.lon);
    if (dl > 180) dl = 360 - dl;
    ext = Math.max(2.4 * Math.hypot(dl * kLon, u.city[2] - res.lat), 2);
  } else if (u) ext = Math.max((u.x1 - u.x0 + 1) * 0.1 * Math.cos((res.lat * Math.PI) / 180), (u.y1 - u.y0 + 1) * 0.1);
  const span = (THREE.MathUtils.clamp(ext * 2.6, 14, 80) * Math.PI) / 180;
  return THREE.MathUtils.clamp(1 + span / (2 * halfV * Math.min(1, camera.aspect)), 1.22, baseDist * 0.85);
}

// Fly the camera to a result, highlight it and show its card.
function focusResult(res) {
  autoSpin = false;
  drawOverlay(res.country, res.unit);
  showCard(res);
  if (listMode === 'history') renderList(); // move the "current" marker
  camDirTarget.copy(res.p).applyQuaternion(globe.quaternion).normalize();
  camDirTarget.y = THREE.MathUtils.clamp(camDirTarget.y, -0.96, 0.96);
  camDirTarget.normalize();
  camTarget = zoomDist(res);
}

function pullButton(el, label, res, detail, name) {
  el.hidden = !res;
  if (!res) return;
  el.dataset.tier = res.tier?.key ?? 'none';
  el.textContent = '';
  const k = document.createElement('small'); k.textContent = label;
  const t = document.createElement('span'); t.append(flagImg(res.country.iso), ` ${name ?? res.title}`);
  t.title = [res.title, res.where.replace(' · ', ', ')].filter(Boolean).join(', ');
  const d = document.createElement('em'); d.textContent = [!name && res.unit?.parent && plainName(res.unit.parent) !== plainName(res.unit.name) && res.unit.parent, detail].filter(Boolean).join(' · ');
  el.append(k, t, d);
  el.onclick = () => { if (!flight && !busy) focusResult(res); };
}

function renderStats(latest) {
  $('tally').hidden = false;
  $('tally-count').textContent = tr(lives === 1 ? 'life1' : 'lifeN', { n: fmt(lives) });
  const row = $('tier-row');
  row.textContent = '';
  for (const t of TIERS) {
    const n = results.filter((r) => r.tier === t).length + (sim.tiers[t.key] ?? 0);
    const chip = document.createElement('span');
    chip.dataset.tier = t.key;
    chip.className = n ? 'on' : '';
    const key = document.createElement('b'), num = document.createElement('i');
    key.textContent = t.key;
    num.textContent = n >= 1000 ? shortFmt.format(n) : n; // 1,377 → 1.4K: the exact count is in the tooltip
    chip.replaceChildren(key, num);
    chip.title = `${tr(`tier_${t.key}`)} (${starsOf(t)}): ${fmt(n)}`;
    row.append(chip);
  }
  const rated = results.filter((r) => r.wealth != null);
  const best = rated.reduce((b, r) => (!b || r.wealth > b.wealth ? r : b), null);
  let rarest = results.reduce((b, r) => (!b || r.country.births < b.country.births ? r : b), null); // from the country with the fewest births
  if (simLives.rarest >= 0 && (!rarest || countries[simLives.cidx[simLives.rarest]].births < rarest.country.births)) rarest = simRecord(simLives.rarest);
  if (simLives.old && (!rarest || simLives.old.country.births < rarest.country.births)) rarest = simLives.old;
  pullButton($('best-pull'), tr('bestLife'), best, best && `${starsOf(best.tier)} · ${usd(best.wage)}`);
  pullButton($('rare-pull'), tr('rarestCountry'), rarest, rarest && oneInText(rarest.country.births / total), rarest && cName(rarest.country));
  const avg = (rated.reduce((t, r) => t + r.wage, 0) + sim.sum) / (rated.length + sim.rated || 1);
  // "Your average: $5,204 · all newborns: $5,333", one part per line
  $('avg-line').replaceChildren(...(rated.length ? tr('avgLine', { you: usd(avg), world: usd(worldWealth) }).split(' · ') : []).map((part) => {
    const row = document.createElement('span');
    row.textContent = part.charAt(0).toUpperCase() + part.slice(1);
    return row;
  }));

  renderList(latest);
}

// The list under the stats: every life in order (newest first), or a count per country.
let listMode = 'history';
let histSort = 'recent'; // recent | best | worst | rare
const HISTORY_ROWS = 300; // rows drawn at once, whatever the number of lives
function renderList(latest) {
  for (const b of document.querySelectorAll('#tally-tabs button')) b.classList.toggle('on', b.dataset.mode === listMode);
  const list = $('tally-list');
  list.textContent = '';
  list.dataset.mode = listMode;
  $('hist-sort').hidden = listMode !== 'history';
  if (listMode === 'history') {
    const order = histSort === 'best' ? topLives(HISTORY_ROWS, (r) => r.wealth ?? -1, simWealth)
      : histSort === 'worst' ? topLives(HISTORY_ROWS, (r) => -(r.wealth ?? Infinity), (i) => -simWealth(i))
      : histSort === 'rare' ? topLives(HISTORY_ROWS, (r) => -r.share, (i) => -simShare(i))
      : histSort === 'wealth' ? topLives(HISTORY_ROWS, (r) => r.fortune ?? -1, simFortune)
      : topLives(HISTORY_ROWS, (r) => r.n, (i) => simLives.num[i]);
    if (order.length) { // column headings
      const head = document.createElement('li');
      head.className = 'cols';
      const w1 = document.createElement('b'); w1.textContent = tr('colWage');
      const w2 = document.createElement('em'); w2.textContent = tr('colWealth');
      head.append(document.createElement('span'), document.createElement('span'), w1, w2);
      list.append(head);
    }
    for (const r of order) {
      const li = document.createElement('li');
      li.dataset.tier = r.tier?.key ?? 'none';
      li.className = r === shown ? 'current' : r === latest ? 'fresh' : '';
      li.tabIndex = 0;
      li.setAttribute('role', 'button');
      li.title = `#${r.n} · ${[r.title, r.native, r.where.replace(' · ', ', ')].filter(Boolean).join(', ')}`;
      const f = document.createElement('span'); f.append(flagImg(r.country.iso));
      const nm = document.createElement('span'); nm.textContent = r.title;
      const b = document.createElement('b'); b.textContent = r.wealth != null ? usd(r.wage) : starsOf(r.tier);
      const wl = document.createElement('em'); wl.textContent = r.fortune != null ? money(r.fortune) : '–';
      li.append(f, nm, b, wl);
      const go = () => { if (!flight && !busy) { $('tally').classList.remove('open'); focusResult(r); } };
      li.onclick = go;
      li.onkeydown = (ev) => { if (ev.code === 'Enter' || ev.code === 'Space') { ev.preventDefault(); go(); } };
      list.append(li);
    }
    const hidden = lives - order.length;
    if (hidden > 0) { // the list shows the first few hundred of the chosen order; the rest are counted
      const more = document.createElement('li');
      more.className = 'more';
      more.textContent = `+ ${fmt(hidden)}`;
      list.append(more);
    }
    return;
  }
  for (const [k, n] of [...tally].sort((x, y) => y[1] - x[1] || x[0].rank - y[0].rank)) {
    const li = document.createElement('li');
    if (k === latest?.country) li.className = 'fresh';
    const f = document.createElement('span'); f.append(flagImg(k.iso));
    const nm = document.createElement('span'); nm.textContent = cName(k);
    const b = document.createElement('b'); b.textContent = `×${n}`;
    li.append(f, nm, b);
    list.append(li);
  }
}

function reset() {
  if (flight || busy) return;
  for (const d of landed) globe.remove(d);
  dots.clear();
  pins.clear();
  landed.length = 0;
  for (const r of rings) globe.remove(r.mesh);
  rings.length = 0;
  visited.clear(); vctx.clearRect(0, 0, OW, OH); tally.clear(); lives = 0;
  sim.tiers = {}; sim.sum = 0; sim.rated = 0;
  simLives.n = 0; simLives.rarest = -1; simLives.old = null; simLives.cache.clear();
  results.length = 0; shown = null;
  drawOverlay(null);
  $('card').hidden = true; $('tally').hidden = true;
  $('hint').classList.remove('gone');
  autoSpin = true;
  camTarget = baseDist;
  camDirTarget.copy(HOME_DIR);
}

// ───────────────────────── 10× roll ─────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function showGacha(pulls) {
  const grid = $('gacha-grid');
  const n = pulls.length;
  grid.textContent = '';
  grid.className = `gacha-grid${n > 25 ? ' dense' : n > 10 ? ' mid' : ''}`;
  $('gacha-title').textContent = n === 10 ? tr('tenLives') : tr('lifeN', { n });
  $('gacha-again').textContent = n === 10 ? tr('rollAgain') : `↻ ${n}×`;
  const step = Math.min(190, 2600 / n); // the whole reveal takes a few seconds whatever the size
  const top = Math.max(...pulls.map((r) => r.tier?.stars ?? 0));
  pulls.forEach((res, i) => {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'tile';
    tile.dataset.tier = res.tier?.key ?? 'none';
    tile.title = [res.title, res.native, res.where.replace(' · ', ', ')].filter(Boolean).join(', ');
    const stars = document.createElement('div'); stars.className = 'tile-stars'; stars.textContent = starsOf(res.tier);
    const flag = document.createElement('div'); flag.className = 'tile-flag'; flag.append(flagImg(res.country.iso));
    const name = document.createElement('div'); name.className = 'tile-name'; name.textContent = res.title;
    const native = document.createElement('div'); native.className = 'tile-native'; native.textContent = res.native ?? '';
    const sub = document.createElement('div'); sub.className = 'tile-sub'; sub.textContent = res.where; // province · country
    const gdp = document.createElement('div'); gdp.className = 'tile-gdp'; gdp.textContent = usd(res.wage);
    const face = document.createElement('div'); face.className = 'tile-face';
    face.append(stars, flag, name, ...(res.native ? [native] : []), sub, gdp);
    tile.append(face);
    tile.onclick = () => { $('gacha').hidden = true; focusResult(res); };
    grid.append(tile);
    // better pulls are held back a beat, like any self-respecting gacha
    const stars5 = res.tier?.stars ?? 0;
    setTimeout(() => {
      tile.classList.add('shown');
      if (stars5 >= 3 && stars5 === top) tile.classList.add('best');
    }, reducedMotion ? 0 : 250 + i * step + (stars5 >= 4 ? 120 : 0));
  });
  const rated = pulls.filter((r) => r.wealth != null);
  const best = rated.reduce((b, r) => (!b || r.wealth > b.wealth ? r : b), null);
  const counts = TIERS.map((t) => [t.key, pulls.filter((r) => r.tier === t).length]).filter(([, n]) => n).map(([k, n]) => `${n}× ${k}`);
  const summary = $('gacha-summary');
  summary.textContent = '';
  if (best) {
    summary.append(`${tr('bestLifeIs')} `, flagImg(best.country.iso),
      ` ${best.title}${best.where ? `, ${best.where.replace(' · ', ', ')}` : ''} — ${usd(best.wage)}.  `);
  }
  summary.append(counts.join(' · '));
  const share = $('gacha-share');
  share.hidden = !best;
  if (best) share.href = shareUrl(tr('shareRoll', { n, place: placeText(best), amount: usd(best.wage), counts: counts.join(' · ') }));
  $('gacha').hidden = false;
}

const ROLL_BUTTONS = ['throw', 'throw10', 'throw25', 'throw100'];
function setBusy(on) {
  busy = on;
  for (const id of ROLL_BUTTONS) $(id).disabled = on;
}
let lastRoll = 10;

// 10×: ten quick throws, one after another. 25× and 100×: every dart thrown at once.
async function roll(n) {
  if (busy || flight || drawing) return;
  if (!pool.items.length) { $('hint').classList.remove('gone'); return; }
  lastRoll = n;
  setBusy(true);
  $('gacha').hidden = true;
  $('card').hidden = true;
  $('hint').classList.add('gone');
  const pulls = [];
  if (n <= 10) {
    for (let i = 0; i < n; i++) pulls.push(await throwDart(null, { fast: true }));
  } else {
    shown = null;
    drawOverlay(null);
    autoSpin = false; // the globe holds still while the volley is in the air
    camTarget = baseDist;
    camDirTarget.copy(HOME_DIR);
    for (const d of landed) d.userData.size = Math.min(d.userData.size, 0.42);
    if (!reducedMotion && camDist < baseDist * 0.8) await sleep(700); // let the camera pull back first
    pulls.push(...await launchVolley(n));
    renderStats(pulls[n - 1]);
    autoSpin = true;
  }
  await sleep(reducedMotion ? 0 : 350);
  showGacha(pulls);
  setBusy(false);
}
const roll10 = () => roll(10);

$('throw').addEventListener('click', () => { if (!busy) throwDart(); });
$('throw10').addEventListener('click', () => roll(10));
$('throw25').addEventListener('click', () => roll(25));
$('throw100').addEventListener('click', () => roll(100));
$('gacha-again').addEventListener('click', () => roll(lastRoll));
$('gacha-close').addEventListener('click', () => { $('gacha').hidden = true; });
$('reset').addEventListener('click', reset);
for (const b of document.querySelectorAll('#tally-tabs button')) b.addEventListener('click', () => { listMode = b.dataset.mode; renderList(); });
{
  const pick = $('hist-sort');
  for (const [value, key] of [['recent', 'sortRecent'], ['best', 'sortBest'], ['worst', 'sortWorst'], ['wealth', 'sortWealth'], ['rare', 'sortRare']]) pick.add(new Option(tr(key), value));
  pick.addEventListener('change', () => { histSort = pick.value; renderList(); });
}
$('card-more').addEventListener('click', () => {
  const open = $('card').classList.toggle('open');
  $('card-more').textContent = tr(open ? 'less' : 'details');
});
$('tally-count').addEventListener('click', () => $('tally').classList.toggle('open'));
document.querySelector('.credit').addEventListener('click', (ev) => { if (!ev.target.closest('a')) ev.currentTarget.classList.toggle('open'); });
// ───────────────────────── city ranking + "roll until better" ─────────────────────────

let ranking = []; // every city, richest first; each gets .rank and .inc (income per person there)
function buildRanking() {
  // Only each country's largest city gets the big-city bonus (the one place where size itself pays).
  const largest = new Map();
  for (const p of grid.places) {
    if (!p?.city || p.pop <= 0) continue;
    const top = largest.get(p.country);
    if (!top || bonusPop(p) > bonusPop(top)) largest.set(p.country, p);
  }
  for (const p of grid.places) if (p) p.bonus = Math.max(largest.get(p.country) === p ? cityBonusOf(p) : 1, p.city ? GLOBAL_CITY[`${p.name}|${p.country.iso}`] ?? 1 : 1);
  ranking = grid.places.filter((p) => p && p.pop > 0 && p.country.wealth != null);
  // Places with no listed city (Pitcairn, Christmas Island...) are in the ranking under their main settlement.
  const withCities = new Set(ranking.map((p) => p.country));
  for (const c of countries) {
    if (withCities.has(c) || c.wealth == null) continue;
    ranking.push((c.entry = { name: LONE_CITY[c.iso]?.[0] ?? cName(c), native: null, parent: null, country: c, ratio: 1, pop: c.gridPop ?? 0, whole: true }));
  }
  for (const p of ranking) { p.ppp = p.country.wealth * p.ratio; p.axes = axesOf(p.country, p); p.inc = scoreFrom(p.axes); p.wage = p.ppp / p.country.pf; p.share = p.whole ? p.country.births / total : shareOf(p.country, p); p.mw = p.country.econ.aw != null ? p.country.econ.aw * p.ratio * (p.bonus ?? 1) : null; }
  ranking.sort((a, b) => b.inc - a.inc);
  // Births at sea come last: there is no wage to rank them by, but the pin can still roll until one.
  ranking.push((SEA.entry = { name: cName(SEA), native: null, parent: null, country: SEA, ratio: 1, pop: 0, whole: true, inc: null, axes: null, ppp: null, wage: null, mw: null, share: SEA.births / total }));
  ranking.forEach((p, i) => { p.rank = i + 1; });
}

let toastTimer = 0;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}

// Keep drawing lives, with no limit, until one lands somewhere at least as rich as `target`; then throw the dart
// for that one.
// The card says how many tries it took.
// With `place`, the roll goes on until a life lands in that very city.
function rollUntilBetter(target, name, place = null) {
  if (busy || flight || drawing) return;
  const wageOf = (it) => (it.city ? it.inc ?? scoreOf(it.country, it) : scoreOf(it)); // the score
  const plainOf = (it) => (it.city ? it.wage : it.wealth != null ? it.wealth / it.pf : null); // the wage in dollars
  const hit = (it) => (place ? it === (place.whole ? place.country : place) : wageOf(it) >= target);
  // what a winning roll can be, and what the losing ones look like (by tier, country and wage)
  const wins = [], winCum = [], missTier = {}, missCountry = new Map();
  let good = 0, prev = 0, missWage = 0;
  pool.items.forEach((it, i) => {
    const wgt = pool.cum[i] - prev;
    prev = pool.cum[i];
    if (hit(it)) { good += wgt; wins.push(it); winCum.push(good); return; }
    const c = it.city ? it.country : it, w = wageOf(it);
    const key = tierOf(w)?.key;
    if (key) missTier[key] = (missTier[key] ?? 0) + wgt;
    if (w != null) missWage += wgt * plainOf(it);
    missCountry.set(c, (missCountry.get(c) ?? 0) + wgt);
  });
  if (!good) { toast(tr(place ? 'notInPlay' : 'nothingBetter')); return; }
  $('ranking').hidden = true;
  $('gacha').hidden = true;
  // How many rolls it takes is drawn from the geometric distribution (each roll wins with probability p), so a
  // one-in-a-billion place does not need a billion rolls run. Only the last SIM_KEEP losing rolls are played out.
  const p = good / pool.total, miss = pool.total - good;
  const tries = p >= 1 ? 1 : 1 + Math.floor(Math.log(1 - Math.random()) / Math.log1p(-p));
  const kept = Math.min(tries - 1, SIM_KEEP), skipped = tries - 1 - kept;
  if (skipped > 0) { // the rolls not played out still count, shared out as the odds say they would fall
    let left = skipped, big = null;
    for (const t of TIERS) {
      if (!missTier[t.key]) continue;
      if (!big || missTier[t.key] > missTier[big]) big = t.key;
      const n = Math.min(left, Math.round((skipped * missTier[t.key]) / miss));
      sim.tiers[t.key] = (sim.tiers[t.key] ?? 0) + n;
      left -= n;
    }
    if (big) sim.tiers[big] += left;
    sim.sum += (skipped * missWage) / miss; sim.rated += skipped;
    for (const [c, wgt] of missCountry) {
      const n = Math.round((skipped * wgt) / miss);
      if (n) tally.set(c, (tally.get(c) ?? 0) + n);
    }
    lives += skipped;
  }
  // The played-out lives each get a number, a dart and landing dot on the globe and a place in the history, and
  // count in the tiers, the average and the per-country tally.
  simMakeRoom(kept);
  const dotAt = new THREE.Vector3();
  for (let k = 0; k < kept; k++) {
    let it;
    do { it = pickItem(); } while (hit(it));
    const birth = birthFrom(it), c = birth.country, w = wageOf(it);
    const index = simPush(birth, ++lives);
    const tier = tierOf(w);
    if (tier) sim.tiers[tier.key] = (sim.tiers[tier.key] ?? 0) + 1;
    if (w != null) { sim.sum += plainOf(it); sim.rated++; }
    tally.set(c, (tally.get(c) ?? 0) + 1);
    const la = (birth.lat * Math.PI) / 180, lo = (birth.lon * Math.PI) / 180;
    dots.add(dotAt.set(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)), tier ? tierColor[tier.key] : tierColor.none);
    pins.add(dotAt, index); // and a dart
  }
  // the winning roll: one of the qualifying places, by its share of births
  const r = Math.random() * good;
  let lo = 0, hi = wins.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (winCum[mid] > r) hi = mid; else lo = mid + 1; }
  throwDart(null, { birth: birthFrom(wins[lo]), tries, beat: name, exact: !!place });
}

const RANK_PAGE = 50;
// Column headings sort the table: click one to sort by it, click again to reverse.
const RANK_COLS = { // key → [value to sort on, direction of the first click]
  rank: [(p) => p.rank, 1], name: [(p) => p.name, 1], country: [(p) => cName(p.country), 1],
  share: [(p) => p.share, -1], wage: [(p) => p.wage, -1], ppp: [(p) => p.ppp, -1], score: [(p) => p.inc, -1], wealth: [(p) => p.mw, -1],
  ...Object.fromEntries(AXES.map((a, i) => [`ax${i}`, [(p) => p.axes?.[i], -1]])),
};
let rankSort = 'rank', rankDir = 1, rankPage = 0;
const pctText = (share) => { const pct = share * 100; return `${pct >= 0.1 ? fmt(pct, 2) : Number(pct.toPrecision(2)).toLocaleString(NUM_LOCALE, { maximumSignificantDigits: 2 })}%`; };
function renderRanking() {
  const q = $('rank-search').value.trim().toLowerCase();
  let rows = ranking;
  if (q) rows = rows.filter((p) => `${p.name} ${p.native ?? ''} ${p.parent ?? ''} ${cName(p.country)} ${p.country.name}`.toLowerCase().includes(q));
  if (rankSort !== 'rank' || rankDir !== 1) {
    const value = RANK_COLS[rankSort][0];
    const text = rankSort === 'name' || rankSort === 'country';
    rows = rows.slice().sort((x, y) => {
      const a = value(x), b = value(y);
      if (a == null || b == null) return (a == null) - (b == null) || x.rank - y.rank; // no figure: always last
      const d = text ? a.localeCompare(b, text && rankSort === 'name' ? 'en' : NUM_LOCALE, { ignorePunctuation: true, sensitivity: 'base' }) : a - b;
      return d * rankDir || x.rank - y.rank;
    });
  }
  for (const btn of document.querySelectorAll('#rank-head button')) {
    const on = btn.dataset.sort === rankSort;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-sort', on ? (rankDir === 1 ? 'ascending' : 'descending') : 'none');
    btn.dataset.arrow = on ? (rankDir === 1 ? '▲' : '▼') : '';
  }
  const pages = Math.max(1, Math.ceil(rows.length / RANK_PAGE));
  rankPage = Math.min(Math.max(rankPage, 0), pages - 1);
  const list = $('rank-list');
  list.textContent = '';
  for (const p of rows.slice(rankPage * RANK_PAGE, (rankPage + 1) * RANK_PAGE)) {
    const li = document.createElement('li');
    li.dataset.tier = tierOf(p.inc)?.key ?? 'none';
    const rank = document.createElement('i'); rank.textContent = fmt(p.rank);
    const nm = document.createElement('span'); nm.append(flagImg(p.country.iso), ` ${p.name}`);
    const where = document.createElement('small'); where.textContent = p.name === cName(p.country) ? '' : [p.native, cName(p.country)].filter(Boolean).join(' · ');
    nm.append(where);
    const share = document.createElement('em'); share.textContent = pctText(p.share); share.title = oneInText(p.share);
    const amount = document.createElement('b'); amount.textContent = p.wage != null ? usd(p.wage) : '–';
    const ppp = document.createElement('b'); ppp.className = 'ppp'; ppp.textContent = p.ppp != null ? usd(p.ppp) : '–';
    const score = document.createElement('b'); score.className = 'score'; score.textContent = p.inc != null ? pts(p.inc) : '–';
    const wl = document.createElement('u'); wl.textContent = p.mw != null ? `≈ ${money(p.mw)}` : '–'; wl.title = tr('avgWealth');
    const go = document.createElement('button');
    go.type = 'button';
    go.textContent = '+';
    go.title = tr('rollUntil');
    go.setAttribute('aria-label', `${tr('rollUntil')}: ${p.name}`);
    go.addEventListener('click', () => rollUntilBetter(p.inc, p.name));
    if (p.inc == null) go.style.visibility = 'hidden'; // nothing to be "at least as good" as
    const here = document.createElement('button'); // a map pin: roll until a life lands in this very city
    here.type = 'button';
    here.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 1a5 5 0 0 0-5 5c0 3.6 5 9 5 9s5-5.4 5-9a5 5 0 0 0-5-5zm0 6.8A1.8 1.8 0 1 1 8 4.2a1.8 1.8 0 0 1 0 3.6z"/></svg>';
    here.title = tr('rollHere');
    here.setAttribute('aria-label', `${tr('rollHere')}: ${p.name}`);
    here.addEventListener('click', () => {
      if (p.country.sea && !settings.sea) { settings.sea = true; saveSettings(); rebuildPool(); } // asking for it turns it on
      rollUntilBetter(p.inc, p.name, p);
    });
    const acts = document.createElement('span');
    acts.className = 'acts';
    acts.append(here, go);
    const axes = AXES.map((a, i) => {
      const cell = document.createElement('span');
      cell.className = 'ax';
      const v = p.axes?.[i];
      cell.textContent = v != null ? Math.round(v) : '–';
      if (v != null) cell.style.color = `hsl(${Math.round(v * 1.2)}, 70%, 68%)`; // red (0) to green (100)
      return cell;
    });
    li.append(rank, nm, share, amount, ppp, wl, ...axes, score, acts);
    list.append(li);
  }
  list.scrollTop = 0;
  $('rank-page').textContent = `${fmt(rankPage + 1)} / ${fmt(pages)}`;
  $('rank-prev').disabled = rankPage === 0;
  $('rank-next').disabled = rankPage >= pages - 1;
  $('rank-note').textContent = tr('rankNote', { n: fmt(ranking.length) });
}
for (const btn of document.querySelectorAll('#rank-head button')) {
  btn.addEventListener('click', () => {
    const key = btn.dataset.sort;
    if (rankSort === key) rankDir = -rankDir; else { rankSort = key; rankDir = RANK_COLS[key][1]; }
    rankPage = 0;
    renderRanking();
  });
}
for (const btn of document.querySelectorAll('#rank-views button')) {
  btn.addEventListener('click', () => {
    $('ranking').classList.toggle('life', btn.dataset.view === 'life');
    for (const b of document.querySelectorAll('#rank-views button')) b.classList.toggle('on', b === btn);
  });
}
$('rank-prev').addEventListener('click', () => { rankPage--; renderRanking(); });
$('rank-next').addEventListener('click', () => { rankPage++; renderRanking(); });
$('ranking-open').addEventListener('click', () => {
  if (flight || busy || drawing) return;
  $('rank-search').value = '';
  rankPage = 0;
  renderRanking();
  $('ranking').hidden = false;
});
$('ranking-close').addEventListener('click', () => { $('ranking').hidden = true; });
$('rank-search').addEventListener('input', () => { rankPage = 0; renderRanking(); });

// ───────────────────────── settings dialog ─────────────────────────

function refreshSettings() {
  $('set-summary').textContent = pool.items.length
    ? tr('inPlay', { n: fmt(pool.cities), pct: fmt(pool.share * 100, pool.share < 0.1 ? 2 : 1) }) : tr('noneInPlay');
  $('area-clear').hidden = !settings.area;
  $('ban-clear').disabled = !settings.banned.size;
  $('sea-toggle').checked = settings.sea;
  $('sea-about').textContent = tr('seaAbout', { n: fmt(SEA.births) });
}
function renderBanList() {
  const q = $('ban-search').value.trim().toLowerCase();
  const list = $('ban-list');
  list.textContent = '';
  // excluded ones first, then by births
  const order = countries.filter((c) => !c.sea).sort((a, b) => settings.banned.has(b.iso) - settings.banned.has(a.iso) || a.rank - b.rank);
  for (const c of order) {
    const name = cName(c);
    if (q && !name.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q)) continue;
    const li = document.createElement('li'), label = document.createElement('label'), box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = settings.banned.has(c.iso);
    box.addEventListener('change', () => {
      if (box.checked) settings.banned.add(c.iso); else settings.banned.delete(c.iso);
      saveSettings(); rebuildPool(); refreshSettings();
    });
    const nm = document.createElement('span'); nm.textContent = name;
    const pct = document.createElement('em'); pct.textContent = `${fmt((c.births / total) * 100, c.births / total < 0.001 ? 3 : 2)}%`;
    label.append(box, flagImg(c.iso), nm, pct);
    li.append(label);
    list.append(li);
  }
}
function openSettings() {
  if (flight || busy || drawing) return;
  $('ban-search').value = '';
  renderBanList();
  refreshSettings();
  $('settings').hidden = false;
}
$('settings-open').addEventListener('click', openSettings);
$('settings-close').addEventListener('click', () => { $('settings').hidden = true; });
$('ban-search').addEventListener('input', renderBanList);
$('ban-clear').addEventListener('click', () => { settings.banned.clear(); saveSettings(); rebuildPool(); renderBanList(); refreshSettings(); });
$('sea-toggle').addEventListener('change', () => { settings.sea = $('sea-toggle').checked; saveSettings(); rebuildPool(); refreshSettings(); });
$('area-clear').addEventListener('click', () => { settings.area = null; saveSettings(); rebuildPool(); refreshSettings(); redrawOverlay(); });
$('area-draw').addEventListener('click', startDrawing);

// ───────────────────────── drawing an area on the globe (desktop) ─────────────────────────

function startDrawing() {
  $('settings').hidden = true;
  drawing = { pts: [] };
  shown = null;
  $('card').hidden = true;
  $('hint').classList.add('gone');
  $('drawbar').hidden = false;
  $('draw-done').disabled = true;
  canvas.classList.add('drawing');
  autoSpin = false;
  camTarget = baseDist;
  redrawOverlay();
}
function endDrawing() {
  drawing = null;
  $('drawbar').hidden = true;
  canvas.classList.remove('drawing');
  redrawOverlay();
}
const areaProbe = new THREE.Vector3();
function addAreaPoint(x, y) {
  ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  if (!raycaster.ray.intersectSphere(unitSphere, areaProbe)) return; // clicked the sky
  areaProbe.applyQuaternion(qTmp.copy(globe.quaternion).invert());
  const pt = [(Math.atan2(areaProbe.x, areaProbe.z) * 180) / Math.PI, (Math.asin(THREE.MathUtils.clamp(areaProbe.y, -1, 1)) * 180) / Math.PI];
  if (!Number.isFinite(pt[0] + pt[1])) return; // window has no size yet
  const last = drawing.pts[drawing.pts.length - 1];
  if (last && Math.hypot(last[0] - pt[0], last[1] - pt[1]) < 0.3) return; // the second half of a double-click
  drawing.pts.push(pt);
  $('draw-done').disabled = drawing.pts.length < 3;
  redrawOverlay();
}
function finishDrawing() {
  if (!drawing || drawing.pts.length < 3) return;
  settings.area = drawing.pts;
  endDrawing();
  saveSettings();
  rebuildPool();
  refreshSettings();
  $('settings').hidden = false; // back to settings, which now shows how many cities are in play
}
$('draw-done').addEventListener('click', finishDrawing);
$('draw-cancel').addEventListener('click', endDrawing);
$('draw-undo').addEventListener('click', () => {
  if (!drawing) return;
  drawing.pts.pop();
  $('draw-done').disabled = drawing.pts.length < 3;
  redrawOverlay();
});
canvas.addEventListener('dblclick', () => { if (drawing) finishDrawing(); });

addEventListener('keydown', (ev) => {
  if (ev.code === 'Escape') { $('gacha').hidden = true; $('settings').hidden = true; $('ranking').hidden = true; if (drawing) endDrawing(); }
  if (ev.target.closest?.('button, a, [role=button], input, select, textarea, label')) return; // let keys reach the focused control
  if (drawing) { if (ev.code === 'Enter') { ev.preventDefault(); finishDrawing(); } return; }
  if ((ev.code === 'Space' || ev.code === 'Enter') && !ev.repeat && !busy && $('gacha').hidden && $('settings').hidden && $('ranking').hidden) {
    ev.preventDefault();
    throwDart();
  }
});

// ───────────────────────── pointer: flick the dart / drag the globe / tap to aim ─────────────────────────

const MIN_DIST = 1.012;
const pointers = new Map(); // active touches/buttons, for pinch-to-zoom
let pinch = null;
const zoomBy = (factor) => {
  autoSpin = false;
  camTarget = THREE.MathUtils.clamp(1 + (camTarget - 1) * factor, MIN_DIST, baseDist * 1.15);
};
const pinchSpan = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

canvas.addEventListener('pointerdown', (ev) => {
  if (busy) return;
  canvas.setPointerCapture(ev.pointerId);
  pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pointers.size === 2) { // second finger down: this is a pinch, not a throw or a drag
    pinch = { span: pinchSpan() };
    aiming = null; rotating = null;
    canvas.classList.remove('aiming');
    return;
  }
  const ds = dartScreenPos();
  const nearDart = handDart && !flight && !drawing && Math.hypot(ev.clientX - ds.x, ev.clientY - ds.y) < 120;
  if (nearDart) {
    aiming = { samples: [{ t: performance.now(), x: ev.clientX, y: ev.clientY }] };
    canvas.classList.add('aiming');
  } else {
    rotating = { x: ev.clientX, y: ev.clientY, x0: ev.clientX, y0: ev.clientY, moved: 0 };
  }
});

canvas.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  if (flight || busy) return;
  zoomBy(Math.exp(THREE.MathUtils.clamp(ev.deltaY, -120, 120) * (ev.ctrlKey ? 0.012 : 0.0022))); // ctrlKey = trackpad pinch
}, { passive: false });

canvas.addEventListener('pointermove', (ev) => {
  if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pinch && pointers.size === 2) {
    const span = pinchSpan();
    if (span > 0 && !flight) zoomBy(pinch.span / span);
    pinch.span = span;
  } else if (aiming) {
    aiming.samples.push({ t: performance.now(), x: ev.clientX, y: ev.clientY });
    if (aiming.samples.length > 12) aiming.samples.shift();
    aiming.pos = pointerToHandPlane(ev.clientX, ev.clientY);
  } else if (rotating) {
    const dx = ev.clientX - rotating.x, dy = ev.clientY - rotating.y;
    rotating.x = ev.clientX; rotating.y = ev.clientY;
    rotating.moved += Math.abs(dx) + Math.abs(dy);
    if (!flight && rotating.moved > 6) {
      // the point under the cursor follows it, whatever the zoom; axes are the camera's own
      autoSpin = false;
      const k = Math.min(1 / globeScreen().r, ((camDist - 1) * 2 * halfV) / innerHeight);
      globe.quaternion
        .premultiply(qTmp.setFromAxisAngle(aimPoint.set(0, 1, 0).applyQuaternion(camera.quaternion), dx * k))
        .premultiply(qTmp.setFromAxisAngle(aimPoint.set(1, 0, 0).applyQuaternion(camera.quaternion), dy * k));
    }
  }
});

// The life whose dart (tip or body) is under this screen point, if any. Darts on the far side don't count.
const dartProbe = new THREE.Vector3(), dartTip = new THREE.Vector3();
function dartAt(x, y) {
  let best = null, bestD = 26; // px
  for (const d of landed) {
    if (!d.userData.res) continue;
    d.getWorldPosition(dartTip);
    if (dartTip.dot(camera.position) < 1) continue; // behind the horizon
    for (const back of [0, -0.12, -0.25, -0.4]) { // along the dart, tip to flights
      dartProbe.set(0, 0, back).applyMatrix4(d.matrixWorld).project(camera);
      const px = ((dartProbe.x + 1) / 2) * innerWidth, py = ((1 - dartProbe.y) / 2) * innerHeight;
      const dist = Math.hypot(px - x, py - y);
      if (dist < bestD) { bestD = dist; best = d.userData.res; }
    }
  }
  if (best) return best;
  // the simplified darts: nearest landing point under the cursor
  const m = pins.matrices;
  let hit = -1;
  bestD = 12;
  for (let i = 0, n = pins.count; i < n; i++) {
    dartTip.set(m[i * 16 + 12], m[i * 16 + 13], m[i * 16 + 14]).applyMatrix4(globe.matrixWorld);
    if (dartTip.dot(camera.position) < 1) continue;
    dartTip.project(camera);
    const dist = Math.hypot(((dartTip.x + 1) / 2) * innerWidth - x, ((1 - dartTip.y) / 2) * innerHeight - y);
    if (dist < bestD) { bestD = dist; hit = i; }
  }
  if (hit >= 0) { const ref = pins.refs[hit]; best = typeof ref === 'number' ? (ref >= 0 ? simRecord(ref) : null) : ref; }
  return best;
}

function endPointer(ev) {
  pointers.delete(ev.pointerId);
  if (pinch) { if (pointers.size < 2) pinch = null; return; }
  if (aiming) {
    const s = aiming.samples, last = s[s.length - 1];
    const first = s.find((q) => last.t - q.t < 110) ?? s[0];
    const dtm = Math.max(last.t - first.t, 1);
    const vx = (last.x - first.x) / dtm, vy = (last.y - first.y) / dtm; // px per ms
    const speed = Math.hypot(vx, vy);
    aiming = null;
    canvas.classList.remove('aiming');
    if (speed > 0.25 && vy < 0) {
      // Extend the flick: where its line passes closest to the globe's centre is where you aimed.
      const { cx, cy, r } = globeScreen();
      const ux = vx / speed, uy = vy / speed;
      const along = Math.max((cx - last.x) * ux + (cy - last.y) * uy, 0);
      const lift = THREE.MathUtils.clamp((speed - 1.4) * 0.22, -0.3, 0.35) * r; // harder flick carries further
      throwDart({ x: last.x + ux * (along + lift), y: last.y + uy * (along + lift) });
    }
  } else if (rotating) {
    const tap = rotating.moved <= 6;
    rotating = null;
    const hit = tap && !flight && !drawing && ev.type === 'pointerup' ? dartAt(ev.clientX, ev.clientY) : null;
    if (drawing) { if (tap && ev.type === 'pointerup') addAreaPoint(ev.clientX, ev.clientY); } // a click adds a corner
    else if (hit) focusResult(hit); // tapping a dart that is already in the globe shows that life again
    else if (tap && !flight && ev.type === 'pointerup' && camDist > baseDist * 0.8) {
      const { cx, cy, r } = globeScreen();
      if (Math.hypot(ev.clientX - cx, ev.clientY - cy) < r) throwDart({ x: ev.clientX, y: ev.clientY });
    }
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

// ───────────────────────── frame loop ─────────────────────────

function resize() {
  const w = innerWidth, h = innerHeight;
  if (!(w > 0 && h > 0)) return; // hidden or zero-size window: keep the last good camera
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  viewShift = compact() && h > w ? Math.round(h * 0.11) : 0;
  if (viewShift) camera.setViewOffset(w, h, 0, viewShift, w, h); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  if (borderMaterial) borderMaterial.uniforms.halfView.value.set(w / 2, h / 2); // in CSS pixels, like its width
  const fit = Math.min(halfV, halfV * camera.aspect);
  baseDist = 1 / ((compact() ? 0.74 : 0.6) * fit);
  if (autoSpin || flight) camTarget = baseDist;
  else if (shown) camTarget = zoomDist(shown);
}
addEventListener('resize', resize);

const clock = new THREE.Clock();
let time = 0;

function tick() {
  const dt = Math.min(clock.getDelta(), 0.05);
  time += dt;

  // One bad number in the globe's rotation or the camera would blank the view for good: recover instead.
  if (!Number.isFinite(globe.quaternion.x + globe.quaternion.y + globe.quaternion.z + globe.quaternion.w)) globe.quaternion.identity();
  if (!finite3(camDir)) camDir.copy(HOME_DIR);
  if (!finite3(camDirTarget)) camDirTarget.copy(HOME_DIR);
  if (!Number.isFinite(camDist)) camDist = baseDist;
  if (!Number.isFinite(camTarget)) camTarget = baseDist;
  const ease = 1 - Math.exp(-dt * 3.2);
  camDist += (camTarget - camDist) * ease;
  qTmp.setFromUnitVectors(camDir, camDirTarget);
  camDir.applyQuaternion(qCam.identity().slerp(qTmp, ease)).normalize();
  camera.position.copy(camDir).multiplyScalar(camDist);
  camera.lookAt(0, 0, 0);
  const near = Math.max(0.001, (camDist - 1) * 0.2);
  if (Math.abs(near - camera.near) > near * 0.05) { camera.near = near; camera.updateProjectionMatrix(); }
  camera.updateMatrixWorld();
  updateTiles(dt);
  if (areaPath.length > 1) { // keep the area outline about 2.5 px wide whatever the zoom
    const w = (2.5 * (camDist - 1) * 2 * halfV) / Math.max(innerHeight, 1);
    if (!areaWidth || Math.abs(w - areaWidth) > areaWidth * 0.04) buildAreaRibbon(w);
  } else if (areaLine.visible) areaLine.visible = false;
  // the waiting dart floats in front of the camera, closer (and smaller) when zoomed in on the surface
  handD = Math.min(2, (camDist - 1) * 0.62);
  hand.set(0, -0.68 * handD * halfV, -handD).applyMatrix4(camera.matrixWorld);
  // darts and markers keep their on-screen size as the camera closes in
  const zf = THREE.MathUtils.clamp((camDist - 1) / (baseDist - 1), 0.001, 1);
  if (overlayMesh) overlayMesh.material.opacity = THREE.MathUtils.clamp(0.3 + (camDist - 1) * 1.4, 0.3, 1); // let the imagery show through up close
  // more than 20 darts in the globe: all of them shrink so the map stays readable
  // (only in the pulled-back view: zoomed in there are few on screen, and they keep their size)
  // How crowded a screenful is goes with the number of darts and with how far out the camera is.
  const darts = landed.length + pins.count;
  const packed = darts > 20 ? Math.sqrt(20 / darts) / Math.max(zf, 0.02) : 1;
  const crowd = Math.min(1, Math.max(0.3, packed));
  // past 1,000 lives the darts are dropped from view and only plain landing dots are drawn
  const dotsOnly = darts > DOTS_ONLY_ABOVE;
  pins.visible = !dotsOnly;
  dots.plain = dotsOnly;
  for (const d of landed) {
    if (d === flight?.dart) continue;
    d.visible = !dotsOnly;
    d.scale.setScalar(d.userData.size * zf * crowd);
  }
  pins.size.value = 0.42 * zf * Math.min(1, Math.max(0.07, packed));

  if (volley.length) stepVolley(dt);
  if (flight) stepFlight(dt);
  else if (autoSpin && !rotating) globe.quaternion.premultiply(rotY(IDLE_SPIN * dt));

  if (!handDart && !flight && handDelay > 0 && (handDelay -= dt) <= 0) spawnHandDart();
  if (handDart) {
    const goal = aiming?.pos ?? hand;
    handDart.position.lerp(goal, 1 - Math.exp(-dt * (aiming ? 30 : 9)));
    handDart.lookAt(aimPoint.set(0, 0.45 * handD, -(handD + 0.6 * handD + 1)).applyMatrix4(camera.matrixWorld));
    handDart.scale.setScalar(handD / 2);
    handDart.rotateZ(Math.sin(time * 1.6) * 0.08);
    if (!aiming) handDart.position.y += Math.sin(time * 2.2) * 0.0006;
  }

  for (let i = wobbles.length - 1; i >= 0; i--) {
    const w = wobbles[i];
    w.t += dt;
    const a = 0.22 * Math.exp(-w.t * 7) * Math.sin(w.t * 46);
    w.inner.rotation.set(a, a * 0.5, 0);
    if (w.t > 1) { w.inner.rotation.set(0, 0, 0); wobbles.splice(i, 1); }
  }
  for (let i = rings.length - 1; i >= 0; i--) {
    const r = rings[i];
    r.t += dt;
    const u = r.t / 0.9;
    r.mesh.scale.setScalar((1 + u * 2.6) * r.k * Math.min(zf * 2.2, 1));
    r.mesh.material.opacity = Math.max(1 - u, 0);
    if (u >= 1) { globe.remove(r.mesh); rings.splice(i, 1); }
  }
  if (shake) {
    shake.t += dt;
    globe.position.copy(shake.dir).multiplyScalar(-0.035 * Math.exp(-shake.t * 9) * Math.cos(shake.t * 34));
    if (shake.t > 0.8) { globe.position.set(0, 0, 0); shake = null; }
  }

  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

// ───────────────────────── boot ─────────────────────────

async function boot() {

  const [atlas, map, bump, water] = await Promise.all([
    fetch('data/countries-50m.json', { cache: 'no-cache' }).then((r) => r.json()),
    // the 4K daytime map first, so the globe shows sooner; the 8K one is swapped in afterwards (see below)
    loadTex('textures/earth-blue-marble.jpg', true),
    loadTex('textures/earth-topology.png'),
    loadTex('textures/earth-water.png'),
    loadGrid(),
    loadCities(),
    fetch('data/region-axes.json', { cache: 'no-cache' }).then((r) => r.json()).then((d) => { regionAxes = d; }).catch(() => {}),
    fetch('data/us-metro.json', { cache: 'no-cache' }).then((r) => r.json()).then((rows) => { usMetro = rows; }).catch(() => {}),
    fetch('data/region-income.json', { cache: 'no-cache' }).then((r) => r.json()).then((d) => { regionIncome = d; }).catch(() => {}),
  ]);
  buildCityPlaces();
  applyUsMetro();
  applyWageElasticity();
  applySuburbs();
  applyRegionIncome();
  normaliseRatios();
  buildRanking();
  setTierCutoffs();
  rebuildPool();
  for (const c of countries) {
    if (!c.units) maxShare = Math.max(maxShare, shareOf(c, null));
    else if (!c.units.some((u) => u.a < u.b && grid.pidK[u.a])) for (const u of c.units) maxShare = Math.max(maxShare, shareOf(c, u)); // no city list
  }
  for (const p of grid.places) if (p?.pop > 0) maxShare = Math.max(maxShare, shareOf(p.country, p));

  const features = new Map(topojson.feature(atlas, atlas.objects.countries).features.map((f) => [f.properties.name, f]));
  for (const c of countries) if (c.shape) c.feature = features.get(c.shape);
  landGeo = topojson.merge(atlas, atlas.objects.countries.geometries);

  const earth = new THREE.Mesh(
    new THREE.SphereGeometry(1, 96, 64),
    new THREE.MeshPhongMaterial({
      map, bumpMap: bump, bumpScale: 1.6, specularMap: water,
      specular: new THREE.Color(0x4a5a70), shininess: 14,
    }),
  );
  earth.rotation.y = -Math.PI / 2; // put longitude 0 on +Z to match llToVec
  globe.add(earth);

  const bctx = baseCanvas.getContext('2d');
  void bctx; // borders are no longer painted into the overlay: they are real lines, sharp at any zoom
  {
    // One quad per border segment, widened in the vertex shader to a constant width on screen.
    const pos = [], other = [], side = [], idx = [];
    let n = 0;
    // Borders follow the UN's view. The source map draws Somaliland and Northern Cyprus as countries and puts
    // Crimea in Russia: the first two lines are left out, and so is the Russia–Ukraine line across Crimea's neck.
    const shapes = atlas.objects.countries;
    const PART_OF = { Somaliland: 'Somalia', 'N. Cyprus': 'Cyprus' };
    const owner = (g) => PART_OF[g.properties.name] ?? g.properties.name;
    const ruUa = (a, b) => [a.properties.name, b.properties.name].sort().join('|') === 'Russia|Ukraine';
    const inCrimea = ([lon, lat]) => lon > 32.5 && lon < 36.7 && lat > 44.3 && lat < 46.35;
    const segments = [];
    for (const line of topojson.mesh(atlas, shapes, (a, b) => a === b || (owner(a) !== owner(b) && !ruUa(a, b))).coordinates) {
      for (let i = 0; i + 1 < line.length; i++) segments.push([line[i], line[i + 1]]);
    }
    for (const line of topojson.mesh(atlas, shapes, (a, b) => a !== b && ruUa(a, b)).coordinates) {
      for (let i = 0; i + 1 < line.length; i++) if (!(inCrimea(line[i]) && inCrimea(line[i + 1]))) segments.push([line[i], line[i + 1]]);
    }
    for (const line of segments) {
      for (let i = 0; i + 1 < line.length; i++) {
        const a = llToVec(line[i][0], line[i][1], 1.0022), b = llToVec(line[i + 1][0], line[i + 1][1], 1.0022);
        pos.push(a.x, a.y, a.z, a.x, a.y, a.z, b.x, b.y, b.z, b.x, b.y, b.z);
        other.push(b.x, b.y, b.z, b.x, b.y, b.z, a.x, a.y, a.z, a.x, a.y, a.z);
        side.push(1, -1, -1, 1);
        idx.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
        n += 4;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('other', new THREE.Float32BufferAttribute(other, 3));
    geo.setAttribute('side', new THREE.Float32BufferAttribute(side, 1));
    geo.setIndex(idx);
    borderMaterial = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { halfView: { value: new THREE.Vector2((innerWidth || 1200) / 2, (innerHeight || 800) / 2) }, width: { value: 1.25 }, color: { value: new THREE.Vector4(1, 1, 1, 0.5) } },
      vertexShader: `
        attribute vec3 other; attribute float side;
        uniform vec2 halfView; uniform float width;
        void main() {
          vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vec4 b = projectionMatrix * modelViewMatrix * vec4(other, 1.0);
          vec2 d = b.xy / b.w * halfView - a.xy / a.w * halfView;   // the segment's direction on screen, in pixels
          float len = length(d);
          d = len > 1e-4 ? d / len : vec2(1.0, 0.0);
          a.xy += vec2(-d.y, d.x) * side * (width * 0.5) / halfView * a.w;
          gl_Position = a;
        }`,
      fragmentShader: 'uniform vec4 color; void main() { gl_FragColor = color; }',
    });
    const borders = new THREE.Mesh(geo, borderMaterial);
    borders.renderOrder = 51;
    borders.frustumCulled = false;
    globe.add(borders);
  }
  const overlay = new THREE.Mesh(
    new THREE.SphereGeometry(1.002, 96, 64),
    new THREE.MeshBasicMaterial({ map: overlayTex, transparent: true, depthWrite: false }),
  );
  overlay.rotation.y = -Math.PI / 2;
  overlay.renderOrder = 50; // above the satellite tiles
  overlayMesh = overlay;
  globe.add(overlay);
  drawOverlay(null);

  resize();
  camDist = camTarget = baseDist;
  tick();
  spawnHandDart();
  $('loading').classList.add('done');
  // 8K daytime map where the GPU and screen can use it (it keeps the zoomed-in view sharp), loaded once the globe
  // is already up: it is three times the size of the 4K one
  if (renderer.capabilities.maxTextureSize >= 8192 && !lowPower && Math.max(innerWidth, innerHeight) >= 900) {
    loadTex('textures/earth-day-8k.jpg', true).then((big) => {
      const old = earth.material.map;
      earth.material.map = big;
      earth.material.needsUpdate = true;
      old.dispose();
    }).catch(() => { /* keep the 4K map */ });
  }
}

boot().catch((err) => {
  console.error(err);
  $('loading').textContent = tr('loadError');
});

// Star count on the GitHub link (left blank if the API is unreachable or rate-limited).
fetch('https://api.github.com/repos/iebb/reborn').then((r) => (r.ok ? r.json() : null)).then((repo) => {
  if (repo?.stargazers_count == null) return;
  $('gh-stars').textContent = `★ ${fmt(repo.stargazers_count)}`;
  $('gh-stars').hidden = false;
}).catch(() => {});

// Small hooks for checking the simulator from the console.
window.reborn = { beatShare, wageBeta: () => wageBeta, pins, rollUntilBetter, ranking: () => ranking, settings, pool, rebuildPool, drawBirth, addAreaPoint, startDrawing, finishDrawing, state2: () => ({ drawing: drawing && drawing.pts.length }), cameraObj: camera, dartAt, landed, simpleName, buildCityPlaces, tiles, zoomBy, dbg: () => ({ tileLevel, tileCount: tiles.size, tilesReady: [...tiles.values()].filter((t) => t.ready && !t.failed).length, cam: camera.position.toArray(), camDir: camDir.toArray(), camDirTarget: camDirTarget.toArray(), camDist, camTarget, baseDist, handD, q: globe.quaternion.toArray(), calls: renderer.info.render.calls }), results, TIERS, focusResult, roll10, roll, pickCountry, randomPointIn, samplePlace, shareOf, nearestCity, grid, countries, throwDart, state: () => ({ lives, flying: !!flight }) };
