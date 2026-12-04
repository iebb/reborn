// Builds data/econ.js from the World Bank API: latest available value per country for each indicator.
// Usage: node tools/build-econ.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const births = JSON.parse(fs.readFileSync(path.join(root, 'data/births.js'), 'utf8').split('window.BIRTH_DATA = ')[1].trim().replace(/;$/, ''));
const isos = new Set(births.countries.map((c) => c.iso));

const INDICATORS = {
  gdp: 'NY.GDP.PCAP.CD',     // GDP per person, current US$
  ppp: 'NY.GDP.PCAP.PP.CD',  // GDP per person, PPP (current international $)
  gni: 'NY.GNP.PCAP.CD',     // GNI per person (Atlas method, US$): average income
  life: 'SP.DYN.LE00.IN',    // life expectancy at birth, years
  u5: 'SH.DYN.MORT',         // deaths before age 5 per 1,000 births
  hhShare: 'NE.CON.PRVT.ZS', // household consumption, % of GDP
  // the life-score axes besides money and health
  edu: 'HD.HCI.EYRS',        // expected years of school by age 18 (Human Capital Index, 2020)
  hom: 'VC.IHR.PSRC.P5',     // intentional homicides per 100,000 people (UNODC)
  va: 'GOV_WGI_VA.EST?source=3', // voice and accountability, -2.5 to 2.5 (Worldwide Governance Indicators)
  gini: 'SI.POV.GINI',        // income Gini index, 0 to 100 (World Bank Poverty and Inequality Platform)
  pm: 'EN.ATM.PM25.MC.M3',   // mean exposure to PM2.5 air pollution, micrograms per cubic metre
};

// Places the World Bank has no GDP for. Rough nominal GDP per person (US$) and the share of it that
// households spend, from national statistics offices and UN/INSEE/CIA estimates. Approximate: flagged est = 2.
const MANUAL = {
  KP: [650, 0.6], TW: [34000, 0.46], YT: [12500, 0.6], RE: [27000, 0.62], EH: [2500, 0.6], GF: [17300, 0.6],
  GP: [27000, 0.62], MQ: [29000, 0.62], JE: [60000, 0.65], GG: [65000, 0.62], GI: [100000, 0.35], VG: [45000, 0.4],
  BQ: [27000, 0.55], AI: [25000, 0.6], CK: [22000, 0.55], WF: [12000, 0.6], BL: [50000, 0.7], TK: [6500, 0.6],
  SH: [8500, 0.6], MS: [16000, 0.6], FK: [90000, 0.25], PM: [30000, 0.55], NU: [19000, 0.55],
};
const out = {};
for (const [key, id] of Object.entries(INDICATORS)) {
  const [code, query = ''] = id.split('?');
  const url = `https://api.worldbank.org/v2/country/all/indicator/${code}?${query ? `${query}&` : ''}format=json&mrnev=1&per_page=500`;
  let res;
  for (let attempt = 0; attempt < 4; attempt++) { // the API sometimes answers 400/5xx under load
    res = await fetch(url);
    if (res.ok) break;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  if (!res.ok) throw new Error(`${id}: HTTP ${res.status}`);
  const [, rows] = await res.json();
  let n = 0;
  for (const r of rows ?? []) {
    const iso = r.country?.id;
    if (!isos.has(iso) || r.value == null) continue;
    (out[iso] ??= {})[key] = +r.value.toPrecision(5);
    (out[iso].y ??= {})[key] = +r.date;
    n++;
  }
  console.log(key, id, n, 'countries');
}
// Many countries' Gini comes from a consumption survey, which reads far more equal than income: India's 23 against
// an income Gini nearer 50. Those are put on an income footing by x1.3 (China's 36 becomes 47, close to its official
// income Gini of 46.5). Which survey each country's figure comes from is read from the World Bank's poverty platform.
{
  const pip = await (await fetch('https://api.worldbank.org/pip/v1/pip?country=all&year=all&povline=2.15&fill_gaps=false&format=json')).json();
  const latest = new Map();
  for (const r of pip) {
    if (r.reporting_level !== 'national') continue;
    const k = r.country_code, old = latest.get(k);
    if (!old || r.reporting_year > old.reporting_year) latest.set(k, r);
  }
  const iso2 = new Map(JSON.parse(fs.readFileSync(path.join(root, 'data/iso-codes.json'), 'utf8')).map((c) => [c[1], c[0]]));
  let n = 0;
  for (const [k, r] of latest) {
    const e = out[iso2.get(k)];
    if (e?.gini != null && r.welfare_type === 'consumption') { e.gini = +(e.gini * 1.3).toFixed(1); e.giniCons = 1; n++; }
  }
  console.log('gini from consumption surveys, raised x1.3:', n);
}
// Household spending per person (nominal US$) = GDP per person x household share of GDP.
// est: 1 = share not reported, taken as the median of countries at a similar income level; 2 = rough manual figures.
for (const [iso, [gdp, share]] of Object.entries(MANUAL)) {
  if (!isos.has(iso) || out[iso]?.gdp != null) continue;
  out[iso] = { ...out[iso], gdp, hh: Math.round(gdp * share), est: 2 };
}
// Micro-states whose GDP is mostly commuter and corporate output: rough household share instead of the income-band median.
// Monaco: no official household accounts, so this is a judgement call, not a measured figure. Its residents are
// the richest population anywhere (roughly a third are dollar millionaires) and housing alone runs to about
// $60,000 a person a year at the 2025 market rent of ~EUR 125/m2/month (Savills). It is set well clear of the
// richest US metro areas (which reach about $120,000 here): $170,000, or 59% of GDP per person.
// Liechtenstein: much of its GDP is earned by commuters; residents are set a little above Switzerland.
const SHARE_FIX = { MC: 59, LI: 30 };
for (const [iso, share] of Object.entries(SHARE_FIX)) {
  const e = out[iso];
  if (e?.gdp != null && e.hhShare == null) { e.hh = +(e.gdp * share / 100).toPrecision(4); e.est = 2; }
}
const known = Object.values(out).filter((e) => e.gdp != null && e.hhShare != null && e.hhShare > 5 && e.hhShare < 130)
  .map((e) => ({ gdp: e.gdp, hhShare: e.hhShare })); // copies: the originals lose hhShare below
const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const shareNear = (gdp) => median(known.slice().sort((a, b) => Math.abs(Math.log(a.gdp / gdp)) - Math.abs(Math.log(b.gdp / gdp))).slice(0, 25).map((e) => e.hhShare));
let nEst = 0;
for (const e of Object.values(out)) {
  if (e.gdp == null || e.hh != null) { delete e.hhShare; continue; }
  const ok = e.hhShare != null && e.hhShare > 5 && e.hhShare < 130;
  if (!ok) { e.est = 1; nEst++; }
  e.hh = +(e.gdp * (ok ? e.hhShare : shareNear(e.gdp)) / 100).toPrecision(4);
  delete e.hhShare;
  if (e.y) delete e.y.hhShare;
}
// Income per person (nominal US$): what residents earn. This is what places are ranked by.
//  - World Bank GNI per person where it exists. GNI already leaves out profits that only pass through a country
//    and pay earned by commuters, so Luxembourg and Liechtenstein come out far below their GDP.
//  - Ireland: even GNI is swollen by multinationals' intellectual property and aircraft leasing. Ireland's own
//    statistics office publishes a corrected measure (modified GNI, GNI*), about 57% of GDP; that share is used.
//  - Places with no GNI figure: 95% of GDP per person, or a rough figure below where GDP is known to mislead
//    (Monaco and Gibraltar: commuters; the Falklands: fishing licences). All of these are flagged incEst.
const INC_SHARE_OF_GDP = { IE: 0.57 };
//  - Offshore finance centres: GNI counts the earnings of international insurers, funds and gaming firms that
//    residents never see. Bermuda, the Cayman Islands and the Isle of Man are set from residents' incomes instead
//    (rough figures, a little under or around the big rich economies they sit beside).
// Monaco: GNI per person as other countries use, from the UN-based figure Knoema reports for 2022 ($240,535).
const INC_MANUAL = { MC: 240535, GI: 60000, FK: 60000, TW: 35000 };
const INC_OVERRIDE = { BM: 80000, KY: 60000, IM: 55000 };

for (const [iso, e] of Object.entries(out)) {
  if (INC_OVERRIDE[iso]) { e.inc = INC_OVERRIDE[iso]; e.incEst = 1; }
  else if (INC_SHARE_OF_GDP[iso] && e.gdp != null) { e.inc = Math.round(e.gdp * INC_SHARE_OF_GDP[iso]); e.incEst = 1; }
  else if (e.gni != null) e.inc = e.gni;
  else if (INC_MANUAL[iso]) { e.inc = INC_MANUAL[iso]; e.incEst = 1; }
  else if (e.gdp != null) { e.inc = Math.round(e.gdp * 0.95); e.incEst = 1; }
}
// Median wealth per adult (US$): what the middle adult owns, net of debt. UBS Global Wealth Report figures as
// tabulated on Wikipedia (data/wealth.wiki): the full 2022 table, 164 countries.
{
  const wiki = fs.readFileSync(path.join(root, 'data/wealth.wiki'), 'utf8');
  const ALIAS = {
    'Hong Kong SAR': 'Hong Kong', 'Mainland China': 'China', 'Congo, Dem. Rep.': 'Democratic Republic of the Congo',
    'Congo, Rep.': 'Republic of the Congo', Czechia: 'Czech Republic', Korea: 'South Korea',
    'Sao Tome and Principe': 'São Tomé and Príncipe', 'St. Lucia': 'Saint Lucia',
    'St. Vincent and the Grenadines': 'Saint Vincent and the Grenadines',
  };
  const isoOf = new Map(births.countries.map((c) => [c.name, c.iso]));
  const num = (t) => +t.replace(/[^\d.]/g, '');
  const put = (name, value, year) => {
    const iso = isoOf.get(ALIAS[name.trim()] ?? name.trim());
    if (iso && out[iso] && value > 0) { out[iso].mw = value; (out[iso].y ??= {}).mw = year; }
  };
  const cut = (from, to) => wiki.slice(wiki.indexOf(from), wiki.indexOf(to));
  let m;
  const all = /\{\{flagg\|[^}]*\|([^|}]+)\}\}\s*\|\|\s*[\d,]+\s*\|\|\s*([\d,]+)\s*\|\|\s*([\d,]+)/g; // location, adults, mean, median
  const byCountry = cut('=== By country ===', '== See also ==');
  while ((m = all.exec(byCountry))) {
    put(m[1], num(m[3]), 2022);
    const iso = isoOf.get(ALIAS[m[1].trim()] ?? m[1].trim());
    if (iso && out[iso]) out[iso].aw = num(m[2]); // average (mean) wealth per adult: the figure shown and modelled
  }
  // the same rows end with the wealth Gini (%): how unequally wealth is spread among the country's adults
  const gini = /\{\{flagg\|[^}]*\|([^|}]+)\}\}(?:\s*\|\|\s*[\d,.]+){7}\s*\|\|\s*([\d.]+)/g;
  while ((m = gini.exec(byCountry))) {
    const iso = isoOf.get(ALIAS[m[1].trim()] ?? m[1].trim());
    if (iso && out[iso]?.mw) out[iso].wg = +m[2];
  }
  // The page's newer top-30 list is not used: it covers few countries and its US figure ($68,998) is far out of
  // line with the full table ($107,739), so one consistent vintage is kept.
  // Places the table leaves out. Two have published estimates: Monaco about $2.1 million a person (New World
  // Wealth, 2019) and Liechtenstein $758,637 an adult (CEOWORLD's ranking, citing UBS); their Ginis are guesses.
  // The rest get the wealth-to-income ratio and the Gini typical of countries at a similar income level.
  // Monaco's Gini is set very high: ordinary residents live beside racing drivers, athletes and financiers.
  const W_BY_HAND = { MC: [2100000, 90], LI: [758637, 75] };
  for (const [iso, [aw, wg]] of Object.entries(W_BY_HAND)) if (out[iso]) Object.assign(out[iso], { aw, wg, wEst: 1 });
  const known = Object.values(out).filter((e) => e.aw && e.wg && e.inc && !e.wEst).map((e) => ({ inc: e.inc, r: e.aw / e.inc, g: e.wg }));
  const mid = (a) => a.sort((x, y) => x - y)[a.length >> 1];
  let nW = 0;
  for (const e of Object.values(out)) {
    if (e.aw || e.inc == null) continue;
    const near = known.slice().sort((a, b) => Math.abs(Math.log(a.inc / e.inc)) - Math.abs(Math.log(b.inc / e.inc))).slice(0, 15);
    e.aw = +(e.inc * mid(near.map((k) => k.r))).toPrecision(3);
    e.wg = mid(near.map((k) => k.g));
    e.wEst = 1;
    nW++;
  }
  console.log('wealth: table', known.length, '; by hand', Object.keys(W_BY_HAND).length, '; estimated from income', nW);
}
// Median income per person (nominal US$ a year): what the middle person lives on. This is what places are ranked by.
//  - Surveyed medians from the World Bank's Poverty and Inequality Platform (data/pip-median.json, see
//    tools/build_pip.py), which are per day in 2021 purchasing-power dollars. They are turned into today's nominal
//    dollars: x 365, x 1.2 for US inflation since 2021, x the country's price level (nominal GDP / PPP GDP).
//  - No survey, or no price level: the average income above times the median-to-average ratio typical of
//    countries at a similar income level. Flagged medEst.
{
  const pip = JSON.parse(fs.readFileSync(path.join(root, 'data/pip-median.json'), 'utf8'));
  const iso3 = new Map(JSON.parse(fs.readFileSync(path.join(root, 'data/iso-codes.json'), 'utf8')).map((c) => [c[1], c[0]]));
  iso3.set('XKX', 'XK');
  const US_INFLATION_SINCE_2021 = 1.2;
  for (const [code, [year, perDay]] of Object.entries(pip)) {
    const e = out[iso3.get(code)];
    if (!e || e.gdp == null || e.ppp == null) continue;
    e.med = +(perDay * 365 * US_INFLATION_SINCE_2021 * (e.gdp / e.ppp)).toPrecision(4);
    (e.y ??= {}).med = year;
  }
  // China publishes its own median: the World Bank's figure for it is a consumption survey, which reads far below
  // income. National Bureau of Statistics, 2024: median disposable income per person 34,707 yuan, at 7.19 to the dollar.
  const MED_OFFICIAL = { CN: [2024, 34707 / 7.19] };
  for (const [iso, [year, value]] of Object.entries(MED_OFFICIAL)) {
    if (out[iso]) { out[iso].med = Math.round(value); (out[iso].y ??= {}).med = year; }
  }
  const known = Object.values(out).filter((e) => e.med != null && e.inc != null).map((e) => ({ inc: e.inc, r: e.med / e.inc }));
  const ratioNear = (inc) => {
    const rs = known.slice().sort((a, b) => Math.abs(Math.log(a.inc / inc)) - Math.abs(Math.log(b.inc / inc))).slice(0, 25).map((k) => k.r).sort((a, b) => a - b);
    return rs[rs.length >> 1];
  };
  let nMed = 0;
  for (const e of Object.values(out)) {
    if (e.med != null || e.inc == null) continue;
    e.med = +(e.inc * ratioNear(e.inc)).toPrecision(4);
    e.medEst = 1;
    nMed++;
  }
  console.log('median income surveyed for', known.length, 'countries; estimated for', nMed);
}
console.log('income estimated for', Object.values(out).filter((e) => e.incEst).length, 'places');
console.log('household share estimated for', nEst, 'countries; manual figures for', Object.values(out).filter((e) => e.est === 2).length);
// Median gross wage of a job, US$ a year: what places are ranked by.
//  - United States: the Bureau of Labor Statistics' median annual wage, all occupations (tools/build_us_metro.py
//    uses the same series for each metropolitan area).
//  - Europe, North America, Central Asia: UNECE gross average monthly wages in US$ (data/wage-unece.wiki);
//    Asia: gross average monthly salaries in US$ (data/wage-asia.wiki). Both are Wikipedia's tabulations of
//    official figures, and both are averages: x 12, then x the country's median-to-mean ratio from its household
//    survey (0.82 where there is none) to get a median. Flagged wageEst 1.
//  - Everywhere else (Africa, Latin America, Oceania, small territories): income per person times the
//    wage-to-income ratio typical of countries at a similar income level. Flagged wageEst 2.
//  - A few places are set by hand from their statistics offices' medians, flagged wageEst 2.
{
  const ALIAS = {
    Czechia: 'Czech Republic', 'Russian Federation': 'Russia', 'Türkiye': 'Turkey', Turkiye: 'Turkey', 'Macau': 'Macao', 'East Timor': 'Timor-Leste',
    'Burma': 'Myanmar', 'Republic of Ireland': 'Ireland', 'Georgia (country)': 'Georgia', 'Kyrgyz Republic': 'Kyrgyzstan',
    'State of Palestine': 'Palestine', 'UAE': 'United Arab Emirates', 'Republic of Moldova': 'Moldova', 'Slovak Republic': 'Slovakia',
  };
  const isoOf = new Map(births.countries.map((c) => [c.name, c.iso]));
  const num = (t) => +t.replace(/[^\d.]/g, '');
  const monthly = {};
  const put = (name, value) => { const iso = isoOf.get(ALIAS[name.trim()] ?? name.trim()); if (iso && value > 0) monthly[iso] ??= value; else if (!iso) unmatched.push(name.trim()); };
  const unmatched = [];
  let m;
  const unece = fs.readFileSync(path.join(root, 'data/wage-unece.wiki'), 'utf8');
  const table = unece.slice(unece.indexOf('== UNECE statistics =='), unece.indexOf('==See also=='));
  const row = /\{\{flagg\|[^|}]*\|([^|}]+)[^}]*\}\}\s*\|\|\s*([\d,]+)/g;
  while ((m = row.exec(table))) put(m[1], num(m[2]));
  const asia = fs.readFileSync(path.join(root, 'data/wage-asia.wiki'), 'utf8');
  const map = asia.slice(asia.indexOf('===Gross average monthly salary==='), asia.indexOf('===Net average monthly salary==='));
  const label = /\[\[([^|\]]+)\|\{\{font color\|[^$}]*\$([\d,]+)/g; // a country with two labels (urban and rural, private and not) gets their average
  const seen = {};
  while ((m = label.exec(map))) (seen[m[1].trim()] ??= new Set()).add(num(m[2]));
  for (const [name, set] of Object.entries(seen)) put(name, [...set].reduce((t, v) => t + v, 0) / set.size);
  const pip = JSON.parse(fs.readFileSync(path.join(root, 'data/pip-median.json'), 'utf8'));
  const iso3 = new Map(JSON.parse(fs.readFileSync(path.join(root, 'data/iso-codes.json'), 'utf8')).map((c) => [c[0], c[1]]));
  const shape = (iso) => { const p = pip[iso === 'XK' ? 'XKX' : iso3.get(iso)]; return p?.[3] ? Math.min(p[1] / p[3], 0.95) : 0.82; };
  const OFFICIAL = { US: 50980 };            // BLS, May 2025
  // Monaco: working residents only, a rough estimate (jobs located in Monaco pay about $65,000, but nine in ten are
  // held by commuters); Liechtenstein: its own published median.
  // Falkland Islands: 2021 census median earnings (about GBP 21,600 across men and women); Saint Helena: its
  // statistics office's median full-time wage, GBP 10,490 in 2023/24.
  // Malaysia: the table's $1,958 a month is far above the statistics office's median monthly wage (about RM 2,700,
  // roughly $620). Macao: median monthly employment earnings of about MOP 17,500 ($2,200). Guyana: its income is
  // swollen by new oil output, so the income-based guess is replaced with a rough $6,000.
  const BY_HAND = { MC: 110000, LI: 93000, FK: 28000, SH: 13300, MY: 7400, MO: 26500, GY: 6000 };
  for (const [iso, e] of Object.entries(out)) {
    if (OFFICIAL[iso]) e.wage = OFFICIAL[iso];
    else if (BY_HAND[iso]) { e.wage = BY_HAND[iso]; e.wageEst = 2; }
    else if (monthly[iso]) { e.wage = +(monthly[iso] * 12 * shape(iso)).toPrecision(4); e.wageEst = 1; }
  }
  const known = Object.values(out).filter((e) => e.wage != null && e.inc != null).map((e) => ({ inc: e.inc, r: e.wage / e.inc }));
  const ratioNear = (inc) => {
    const rs = known.slice().sort((a, b) => Math.abs(Math.log(a.inc / inc)) - Math.abs(Math.log(b.inc / inc))).slice(0, 15).map((k) => k.r).sort((a, b) => a - b);
    return rs[rs.length >> 1];
  };
  let nGuess = 0;
  for (const e of Object.values(out)) {
    if (e.wage != null || e.inc == null) continue;
    e.wage = +(e.inc * ratioNear(e.inc)).toPrecision(4);
    e.wageEst = 2;
    nGuess++;
  }
  console.log('wages: from tables', Object.keys(monthly).length, '; guessed from income', nGuess, '; unmatched names:', [...new Set(unmatched)].join(', '));
}

// Purchasing power: pf = how much further a dollar goes there than in the US (GDP per person at PPP / nominal).
// A wage times pf is the wage "at US prices", which is what places are ranked and coloured by.
// Where the World Bank has no PPP figure, a neighbour's factor is used, else that of countries at a similar income.
{
  const LIKE = { MC: 'FR', LI: 'CH', GI: 'ES', JE: 'GB', GG: 'GB', IM: 'GB', TW: 'KR', KP: 'VN', CU: 'DO', GF: 'SR', GP: 'DM', MQ: 'DM',
    RE: 'MU', YT: 'KM', NC: 'FJ', PF: 'FJ', GU: 'PW', MP: 'PW', AS: 'WS', BL: 'KN', MF: 'KN', AI: 'KN', MS: 'KN', VG: 'KN', BQ: 'CW',
    FK: 'GB', PM: 'CA', SH: 'GB', CK: 'NZ', NU: 'NZ', TK: 'WS', WF: 'FJ', EH: 'MA' };
  for (const e of Object.values(out)) if (e.gdp && e.ppp) e.pf = +(e.ppp / e.gdp).toFixed(3);
  const known = Object.values(out).filter((e) => e.pf && e.inc).map((e) => ({ inc: e.inc, pf: e.pf }));
  for (const [iso, e] of Object.entries(out)) {
    if (e.pf) continue;
    const like = out[LIKE[iso]]?.pf;
    const near = known.slice().sort((a, b) => Math.abs(Math.log(a.inc / (e.inc ?? 1))) - Math.abs(Math.log(b.inc / (e.inc ?? 1)))).slice(0, 15).map((k) => k.pf).sort((a, b) => a - b);
    e.pf = like ?? near[near.length >> 1];
    e.pfEst = 1;
  }
}

// ISO-coded places inside another country's statistics take that country's figures, flagged as estimates.
// (Pitcairn uses New Zealand's currency and services.)
const SAME_AS = { AX: 'FI', SJ: 'NO', NF: 'AU', CX: 'AU', CC: 'AU', PN: 'NZ' };
for (const [iso, parent] of Object.entries(SAME_AS)) {
  if (isos.has(iso) && out[parent]) out[iso] = { ...structuredClone(out[parent]), est: out[parent].est ?? 1, incEst: 1, medEst: 1, borrowed: parent };
}
// ...except what their own residents earn, where that is known. Ratio to the parent country's median:
//  Christmas Island, Cocos and Norfolk Island: 2021 census median weekly personal income ($1,233, $741 and $736
//  against Australia's $805); Svalbard: average income 23% above the mainland (Statistics Norway, 2006).
//  Pitcairn: no statistics; islanders live on part-time government jobs at about NZ$10 an hour, honey and
//  curio sales, so roughly a fifth of New Zealand's level (a rough guess).
const RESIDENT_RATIO = { CX: 1233 / 805, CC: 741 / 805, NF: 736 / 805, SJ: 1.23, PN: 0.2 };
for (const [iso, r] of Object.entries(RESIDENT_RATIO)) {
  const e = out[iso];
  if (!e) continue;
  for (const k of ['wage', 'med', 'inc']) if (e[k] != null) e[k] = +(e[k] * r).toPrecision(4);
  e.wageEst = 2;
}
// Pitcairn's wealth is scaled down the same way (it would otherwise show New Zealand's).
for (const k of ['aw', 'mw']) if (out.PN?.[k]) { out.PN[k] = Math.round(out.PN[k] * RESIDENT_RATIO.PN); out.PN.wEst = 1; }
// Remote islands pay a premium for nearly everything they import, so a dollar goes less far than in the parent
// country: its purchasing-power factor is cut by 15% (a rough allowance, not a measured price level).
for (const iso of ['CX', 'CC', 'NF', 'SJ', 'FK', 'SH', 'PN']) {
  if (out[iso]?.pf) { out[iso].pf = +(out[iso].pf * 0.85).toFixed(3); out[iso].pfEst = 1; }
}

fs.writeFileSync(path.join(root, 'data/econ.js'), `// Generated by tools/build-econ.mjs — do not edit by hand.
// Source: World Bank Open Data (https://data.worldbank.org), latest available year per country. "y" holds those years.
// inc = income per person (nominal US$, GNI-based; incEst marks estimates), the figure places are ranked by.
// pf = purchasing-power factor (PPP / nominal; pfEst marks borrowed ones); wage x pf is what places are ranked by.
// wage = median gross wage of a job a year (US$; wageEst 1 = from an average, 2 = rough), the figure places are ranked by.
// med = median income per person a year (nominal US$; medEst marks estimates), the figure places are ranked by.
// aw = average wealth per adult (US$, UBS; wEst marks estimates); mw = the median; wg = wealth Gini (%).
// hh = household spending per person (nominal US$); est marks estimated entries (see the build script).
window.ECON_DATA = ${JSON.stringify(out)};
`);
const missing = births.countries.filter((c) => out[c.iso]?.wage == null);
console.log('no spending figure:', missing.map((c) => `${c.name} (${c.births})`).join(', '));
console.log('share of births without a figure:', (missing.reduce((a, c) => a + c.births, 0) / births.total * 100).toFixed(2) + '%');
console.log('no PPP but GDP:', births.countries.filter((c) => !out[c.iso]?.ppp && out[c.iso]?.gdp).map((c) => c.name).join(', '));
console.log('sample', JSON.stringify(out.IN), JSON.stringify(out.US));
