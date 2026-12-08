// Builds data/borders.json, the border and country-shape map the app loads: Natural Earth 1:50m
// (data/countries-50m.json, from world-atlas) with its coastlines and borders simplified to about a fifth of the
// points. Small countries and territories (under about 5 square degrees: microstates, island nations) keep every
// point, since simplifying them flattens or even turns them inside out; elsewhere every ring keeps at least its four
// most important points, so small islands stay shapes with an area. The unused "land" layer is left out.
//
// Needs the topojson-client and topojson-simplify packages, resolved from the current directory:
//   npm i --no-save topojson-client topojson-simplify && node tools/build_borders.mjs
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const require = createRequire(path.join(process.cwd(), 'x.js'));
const { presimplify, quantile, simplify } = require('topojson-simplify');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP = 0.2; // share of points kept
const MIN_POINTS = 4; // per ring
const SMALL = 5; // square degrees (lon x lat): countries smaller than this are kept whole

const topo = JSON.parse(fs.readFileSync(path.join(root, 'data/countries-50m.json'), 'utf8'));
delete topo.objects.land;
const pre = presimplify(topo); // arcs become absolute coordinates with a weight as a third value
const minWeight = quantile(pre, KEEP); // the weight above which that share of points lies
// every ring: its MIN_POINTS highest-weighted points are kept whatever the threshold
const ringsOf = (g) => (g.type === 'Polygon' ? g.arcs : g.type === 'MultiPolygon' ? g.arcs.flat() : []);
const arcOf = (i) => pre.arcs[i < 0 ? ~i : i];
const ringArea = (ring) => { // shoelace, in square degrees
  const pts = ring.flatMap(arcOf);
  let a = 0;
  for (let i = 0; i + 1 < pts.length; i++) a += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
  return Math.abs(a / 2);
};
let kept = 0, whole = 0;
for (const g of pre.objects.countries.geometries) {
  const rings = ringsOf(g);
  if (rings.reduce((t, r) => t + ringArea(r), 0) < SMALL) {
    for (const ring of rings) for (const i of ring) for (const p of arcOf(i)) p[2] = Infinity;
    whole++;
    continue;
  }
  for (const ring of rings) {
    const pts = ring.flatMap((i) => pre.arcs[i < 0 ? ~i : i]);
    const top = pts.filter((p) => p[2] < minWeight).sort((a, b) => b[2] - a[2]).slice(0, MIN_POINTS - Math.min(MIN_POINTS, pts.filter((p) => p[2] >= minWeight).length));
    for (const p of top) p[2] = Infinity;
    kept += top.length;
  }
}
const out = simplify(pre, minWeight);
// back to the compact quantized form: integer, delta-encoded arcs
const [sx, sy] = topo.transform.scale, [tx, ty] = topo.transform.translate;
out.arcs = out.arcs.map((arc) => {
  let px = 0, py = 0;
  return arc.map(([x, y]) => {
    const qx = Math.round((x - tx) / sx), qy = Math.round((y - ty) / sy);
    const d = [qx - px, qy - py];
    px = qx; py = qy;
    return d;
  });
});
out.transform = topo.transform;
fs.writeFileSync(path.join(root, 'data/borders.json'), JSON.stringify(out));
console.log(`${whole} small countries kept whole, ${kept} extra points kept for small rings; ${out.arcs.reduce((t, a) => t + a.length, 0)} points (from ${topo.arcs.reduce((t, a) => t + a.length, 0)})`);
