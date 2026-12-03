// Builds data/births.js from the Wikipedia wikitext (data/source.wiki).
// Refresh the source with:
//   curl -sL "https://en.wikipedia.org/w/index.php?title=List_of_countries_by_number_of_births&action=raw" -o data/source.wiki
// then run: node tools/build-data.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const wiki = fs.readFileSync(path.join(root, 'data/source.wiki'), 'utf8');
const atlas = JSON.parse(fs.readFileSync(path.join(root, 'data/countries-50m.json'), 'utf8'));
const codes = JSON.parse(fs.readFileSync(path.join(root, 'data/iso-codes.json'), 'utf8'));

// Wikipedia name -> Natural Earth name, where they differ
const ALIAS = {
  'Democratic Republic of the Congo': 'Dem. Rep. Congo', 'United States': 'United States of America',
  'South Sudan': 'S. Sudan', 'Central African Republic': 'Central African Rep.', 'Republic of the Congo': 'Congo',
  'Dominican Republic': 'Dominican Rep.', 'Czech Republic': 'Czechia', 'Equatorial Guinea': 'Eq. Guinea',
  'Eswatini': 'eSwatini', 'Bosnia and Herzegovina': 'Bosnia and Herz.', 'Solomon Islands': 'Solomon Is.',
  'North Macedonia': 'Macedonia', 'Western Sahara': 'W. Sahara', 'São Tomé and Príncipe': 'São Tomé and Principe',
  'Cape Verde': 'Cabo Verde', 'French Polynesia': 'Fr. Polynesia', 'Saint Vincent and the Grenadines': 'St. Vin. and Gren.',
  'Antigua and Barbuda': 'Antigua and Barb.', 'United States Virgin Islands': 'U.S. Virgin Is.', 'Cayman Islands': 'Cayman Is.',
  'Faroe Islands': 'Faeroe Is.', 'Marshall Islands': 'Marshall Is.', 'Saint Kitts and Nevis': 'St. Kitts and Nevis',
  'Turks and Caicos Islands': 'Turks and Caicos Is.', 'Northern Mariana Islands': 'N. Mariana Is.',
  'British Virgin Islands': 'British Virgin Is.', 'Saint Martin': 'St-Martin', 'Cook Islands': 'Cook Is.',
  'Wallis and Futuna': 'Wallis and Futuna Is.', 'Saint Barthélemy': 'St-Barthélemy', 'Falkland Islands': 'Falkland Is.',
  'Saint Pierre and Miquelon': 'St. Pierre and Miquelon',
};
// Places with no shape of their own in the map data: [iso2, lon, lat]
const POINTS = {
  'Mayotte': ['YT', 45.15, -12.82], 'Réunion': ['RE', 55.53, -21.13], 'French Guiana': ['GF', -52.33, 4.93],
  'Guadeloupe': ['GP', -61.55, 16.25], 'Martinique': ['MQ', -61.02, 14.64], 'Gibraltar': ['GI', -5.35, 36.14],
  'Bonaire, Sint Eustatius and Saba': ['BQ', -68.27, 12.18], 'Tuvalu': ['TV', 179.2, -8.52], 'Tokelau': ['TK', -171.85, -9.2],
};
const ISO_FIX = { 'Kosovo': 'XK' };
// Places with their own ISO 3166-1 code that the UN table counts inside another country. Their births (rough
// figures from their statistics offices) are taken out of the parent's so the world total is unchanged.
const SPLIT = [
  { name: 'Åland Islands', iso: 'AX', births: 250, from: 'Finland', shape: 'Åland' },
  { name: 'Svalbard and Jan Mayen', iso: 'SJ', births: 10, from: 'Norway', pt: [15.63, 78.22] },
  // Australia's external territories. The ABS counted 33 births in 2021 to mothers living in Norfolk Island,
  // Christmas Island, the Cocos (Keeling) Islands and Jervis Bay together; that total is shared out by their
  // 2021 census populations (2,188 / 1,692 / 593 / 310).
  { name: 'Norfolk Island', iso: 'NF', births: 15, from: 'Australia', shape: 'Norfolk Island' },
  { name: 'Christmas Island', iso: 'CX', births: 12, from: 'Australia', pt: [105.68, -10.45] },
  { name: 'Cocos (Keeling) Islands', iso: 'CC', births: 4, from: 'Australia', pt: [96.83, -12.16] },
  // Places where a birth is rarer than once a year get the long-run rate instead of zero. These are in no
  // country's count, so they add (a fraction of a birth) to the world total.
  //  - Pitcairn: two children born between 1986 and 2012 (CIA World Factbook), about one every 13 years.
  //  - Antarctica: 11 births on record, all at Argentine and Chilean bases in 1978-85, so 11 in the 48 years since
  //    the first; placed at Esperanza Base, where the first was born.
  { name: 'Pitcairn Islands', iso: 'PN', births: 1 / 13, shape: 'Pitcairn Is.' },
  { name: 'Antarctica', iso: 'AQ', births: 11 / 48, pt: [-57.0, -63.4] },
];

const byNum = new Map(codes.map(c => [c[2], c[0]]));
const shapes = new Map(atlas.objects.countries.geometries.map(g => [g.properties.name, g.id]));
const rows = [];
const re = /\|\s*\{\{flag(?:country)?\|([^}|]+)[^}]*\}\}[^\n]*\n\|\s*([\d,]+)/g;
let m;
while ((m = re.exec(wiki))) {
  const name = m[1].trim(), births = +m[2].replace(/,/g, '');
  const shape = ALIAS[name] ?? name;
  if (shapes.has(shape)) {
    const iso = ISO_FIX[name] ?? byNum.get(String(shapes.get(shape)).padStart(3, '0'));
    if (!iso) throw new Error('no ISO code for ' + name);
    rows.push({ name, births, iso, shape });
  } else if (POINTS[name]) {
    const [iso, lon, lat] = POINTS[name];
    rows.push({ name, births, iso, pt: [lon, lat] });
  } else throw new Error('unmatched country: ' + name);
}
for (const { from, ...row } of SPLIT) {
  if (from) {
    const parent = rows.find((r) => r.name === from);
    if (!parent) throw new Error('no parent row: ' + from);
    parent.births -= row.births;
  }
  row.births = +row.births.toFixed(4);
  if (row.shape && !shapes.has(row.shape)) throw new Error('no shape: ' + row.shape);
  rows.push(row);
}
rows.sort((a, b) => b.births - a.births);
const total = rows.reduce((a, r) => a + r.births, 0);
const yearM = wiki.match(/births<br\/>\((\d{4})\)/);
const out = `// Generated by tools/build-data.mjs — do not edit by hand.
// Source: https://en.wikipedia.org/wiki/List_of_countries_by_number_of_births (UN World Population Prospects 2024)
window.BIRTH_DATA = ${JSON.stringify({ year: +(yearM?.[1] ?? 2026), total, countries: rows })};
`;
fs.writeFileSync(path.join(root, 'data/births.js'), out);
console.log(`${rows.length} countries, ${total.toLocaleString()} births, year ${yearM?.[1]}`);
