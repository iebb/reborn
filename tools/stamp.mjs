// Gives every script, stylesheet, texture and data file a version in its URL ("app.js?v=3f2a91c0d4"), taken from
// its content, so browsers can cache them for a year (see _headers) and still fetch a new copy as soon as a file
// changes. index.html is the only file browsers check on every visit; it carries the versions.
//
// Runs on deploy: wrangler.jsonc names it as the build command, so `wrangler deploy` (and Cloudflare's build on
// each push) stamps index.html in place just before uploading. On a local deploy that leaves index.html modified:
// discard that change (`git checkout index.html`). Under `wrangler dev` or run by hand without --force it does
// nothing, so the local preview keeps plain URLs.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.env.WRANGLER_COMMAND;
if (!process.argv.includes('--force') && mode !== 'deploy' && mode !== 'versions upload') {
  console.log(`stamp: skipped (${mode ?? 'not a deploy'})`);
  process.exit(0);
}

const FILES = [
  'style.css', 'app.js', 'i18n.js',
  'vendor/three.module.min.js', 'vendor/d3-array.min.js', 'vendor/d3-geo.min.js', 'vendor/topojson-client.min.js',
  'data/births.js', 'data/econ.js', 'data/regions.json', 'data/units.webp', 'data/pop.webp', 'data/places.json',
  'data/places.webp', 'data/borders.json', 'data/region-axes.json', 'data/us-metro.json', 'data/region-income.json',
  'textures/earth-2k.webp', 'textures/earth-4k.webp', 'textures/earth-8k.webp', 'textures/earth-topology.webp', 'textures/earth-water.webp',
];
const v = {};
for (const f of FILES) {
  const file = path.join(root, f);
  if (!fs.existsSync(file)) { console.error(`stamp: missing ${f}`); process.exit(1); } // fail the deploy, not the visitors
  v[f] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
}

const page = path.join(root, 'index.html');
let html = fs.readFileSync(page, 'utf8');
if (html.includes('window.ASSET_V')) { console.error('stamp: index.html is already stamped'); process.exit(1); }
let n = 0;
// src="app.js", href="data/pop.webp", and the importmap's "./vendor/three.module.min.js"
html = html.replace(/((?:src|href)="|"\.\/)([^"?]+)"/g, (all, pre, f) => (v[f] ? (n++, `${pre}${f}?v=${v[f]}"`) : all));
// the app looks the rest up itself (fetches, textures): tell it the versions before it runs
html = html.replace('<script type="importmap">', `<script>window.ASSET_V=${JSON.stringify(v)}</script>\n<script type="importmap">`);
if (!html.includes('window.ASSET_V')) { console.error('stamp: no importmap to put the versions before'); process.exit(1); }
for (const f of ['app.js', 'style.css', 'vendor/three.module.min.js']) {
  if (!html.includes(`${f}?v=`)) { console.error(`stamp: ${f} is not referenced from index.html`); process.exit(1); }
}
fs.writeFileSync(page, html);
console.log(`stamp: ${n} references in index.html, ${FILES.length} versions for the app`);
