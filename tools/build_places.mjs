// Works out the cities ahead of time, so visitors' browsers do not have to: which listed towns count as cities
// in each country, and which populated map square belongs to which city (the nearest one in its country).
// Writes data/places.json (the cities, in place-id order) and data/places.webp (each 0.1° square's place id,
// 24-bit RGB, lossless), and data/regions.json (units.json trimmed to what the app reads). The functions below are the app's own, unchanged; the app now only reads the result.
//
// Inputs: data/births.js, data/units.json, data/units.webp, data/pop.webp, data/cities.json.
// Needs python3 with Pillow (to read and write WebP).    Usage: node tools/build_places.mjs
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { countries } = JSON.parse(fs.readFileSync(path.join(root, 'data/births.js'), 'utf8').split('window.BIRTH_DATA = ')[1].trim().replace(/;$/, ''));
countries.push({ name: 'At sea', iso: 'SEA', births: 500, sea: true }); // as the app does: it is in COUNTRY_NAMES there
const PY_READ = 'import sys; from PIL import Image; sys.stdout.buffer.write(Image.open(sys.argv[1]).convert("RGBA").tobytes())';
const PY_WRITE = 'import sys; from PIL import Image; w, h = int(sys.argv[2]), int(sys.argv[3]); ' +
  'Image.frombytes("RGB", (w, h), sys.stdin.buffer.read()).save(sys.argv[1], lossless=True, quality=100, method=6)';
// stand-ins for the browser's fetch and image decoding, so the app's loaders run as they are
const fetch = async (file) => ({ json: async () => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')) });
const readRaster = async (file) => new Uint8Array(execFileSync('python3', ['-I', '-c', PY_READ, path.join(root, file)], { maxBuffer: 1 << 30 }));
const grid = { w: 0, h: 0, ids: null, cells: null, cum: null, units: [] };

// ───────────── from app.js ─────────────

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
    const q = (pd[j] << 8) | pd[j + 1]; // people as ln(1 + people) x popLog, 10 bits (within 1.4% of the source)
    if (!q) continue;
    const k = cursor[id]++;
    cells[k] = i;
    cum[k] = Math.expm1(q / meta.popLog);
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
  return places.length - 1;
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

// ───────────── build and write ─────────────

await loadGrid();
await loadCities();
buildCityPlaces();
const { w, h, places, pid, pidK } = grid;
const rows = places.slice(1).map((p) => [
  p.city[0], p.city[1], p.city[2], p.city[3], p.city[4], p.city[5], p.city[6], p.city[7], p.country.iso, p.parent, p.shownPop ?? 0,
]);
fs.writeFileSync(path.join(root, 'data/places.json'), JSON.stringify({ places: rows }));
// data/regions.json: the part of units.json the app needs. Each region is [country index, local GDP ratio]; names and
// extents are kept only for regions with a populated square that belongs to no city (nothing else ever shows them).
const meta = JSON.parse(fs.readFileSync(path.join(root, 'data/units.json'), 'utf8'));
const isos = [...new Set(meta.units.map((r) => r[2]))];
let named = 0;
const regions = grid.units.map((u, i) => {
  const row = [isos.indexOf(meta.units[i][2]), u.ratio];
  let loose = false;
  for (let k = u.a; k < u.b && !loose; k++) loose = !pidK[k];
  if (loose) { named++; row.push(u.name, u.parent, u.x0, u.y0, u.x1, u.y1); }
  return row;
});
fs.writeFileSync(path.join(root, 'data/regions.json'), JSON.stringify({ w, h, popLog: meta.popLog, isos, units: regions }));
console.log(`${regions.length} regions, ${named} with a name and extent`);
const rgb = Buffer.alloc(w * h * 3);
for (let i = 0; i < w * h; i++) { rgb[i * 3] = pid[i] >> 16; rgb[i * 3 + 1] = (pid[i] >> 8) & 255; rgb[i * 3 + 2] = pid[i] & 255; }
execFileSync('python3', ['-I', '-c', PY_WRITE, path.join(root, 'data/places.webp'), String(w), String(h)], { input: rgb });
let hash = 0;
for (let k = 0; k < pidK.length; k++) hash = (hash * 31 + pidK[k]) >>> 0;
console.log(`${rows.length} places, ${rows.filter((r, i) => places[i + 1].pop > 0).length} with people; cell hash ${hash}`);
