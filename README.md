# Reborn

Throw a dart at the globe and be born somewhere on Earth, with the odds real babies face.

- The country is drawn by its share of 2026 births (UN World Population Prospects 2024, via Wikipedia).
- The spot inside the country is drawn from a 0.1° population grid (GHS-POP 2025) and named after the nearest
  of the country's main cities (those over 100,000 people, 1,000 per country at most).
- Each landing shows income, household spending and GDP per person (World Bank, nominal US$, scaled locally
  with Kummu et al. district estimates), life expectancy and child survival. Its rarity tier is set by the median
  gross wage of a job there (US metros: BLS; countries: UNECE and other official averages turned into medians;
  the rest estimated, see `tools/build-econ.mjs`).

The interface is available in ten languages (English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch,
Português, Русский); the strings live in `i18n.js`. It follows the browser's language and can be switched from the picker.

Borders and country assignment follow the UN: a place is its own entry only if it has an ISO 3166-1 code (or is
Kosovo). Crimea counts as Ukraine, Somaliland as Somalia, Northern Cyprus as Cyprus; French Guiana, Hong Kong,
Puerto Rico, Åland and Svalbard stand on their own.

## Run locally

```bash
python3 -m http.server 4173
```

Then open http://localhost:4173.

## Rebuild the data

The app only needs the files in `data/`. To regenerate them:

| Output | Script | Needs |
| --- | --- | --- |
| `data/births.js` | `node tools/build-data.mjs` | `data/source.wiki` (Wikipedia wikitext) |
| `data/us-metro.json` | `python3 tools/build_us_metro.py cities15000.txt list1_2023.xlsx cache.json` | BLS median wages by metro area, Census metro list, GeoNames |
| `data/region-income.json` | `python3 tools/build_region_income.py` | `data/cn-income.wiki` (Wikipedia: Chinese provinces by disposable income) |
| local ratios in `data/units.json` (build input, not deployed) | `python3 tools/build_ratios.py cache/gdp01.npy` | the GDP grid; no caps |
| `data/pip-median.json` | `python3 tools/build_pip.py pip.json` | World Bank Poverty and Inequality Platform |
| `data/econ.js` | `node tools/build-econ.mjs` | World Bank API, `data/pip-median.json`, `data/wealth.wiki` (Wikipedia: wealth per adult) |
| `data/cities.json` (build input, not deployed) | `python3 tools/build_cities.py cities15000.txt alternateNamesV2.txt countryInfo.txt` | GeoNames dumps (the last two add native-script names) |
| population grid | `python3 tools/build_pop_grid.py ghs.tif cache/pop01.npy` | GHS-POP 30 arc-second raster |
| GDP grid | `python3 tools/build_gdp_grid.py gdp.tif cache/gdp01.npy` | Kummu et al. ADM2 raster |
| `data/units.*`, `data/pop.webp` | `python3 tools/build_geo.py cache/` | the two grids, Natural Earth admin-1 |
| `data/borders.json` | `npm i --no-save topojson-client topojson-simplify && node tools/build_borders.mjs` | world-atlas `countries-50m.json` (build input, not deployed), simplified to a fifth of the points |
| `data/places.*`, `data/regions.json` | `node tools/build_places.mjs` (rerun after the grids, `data/units.json` or the city list change) | which towns count as cities and which map squares belong to each, worked out ahead of time |

Source URLs are in the header of each script.

## Deploy

Hosted on Cloudflare Workers static assets at https://reborn.ieb.app. Pushing to `main` deploys.

## Credits

Births: UN WPP 2024 / Wikipedia · Population: GHS-POP (JRC) · Boundaries: Natural Earth, geoBoundaries ·
Cities: GeoNames · Economy: World Bank; Kummu et al. · Globe: NASA Blue Marble, Solar System Scope ·
Close-up imagery: Esri World Imagery ·
Flags: Twemoji (CC BY 4.0).

## Licence

## Caching and deploys

`wrangler deploy` (and Cloudflare's build on every push) first runs `tools/stamp.mjs`, which adds each script's,
stylesheet's, texture's and data file's content version to its URL in `index.html` (`app.js?v=…`). Those files are
cached for a year (`_headers`); `index.html` is checked on every visit, so a change reaches visitors on the next
load. Locally nothing is stamped. After a local `wrangler deploy`, discard the stamped `index.html`
(`git checkout index.html`).

Code: MIT (see `LICENSE`). The data, textures and flags keep the licences of their sources listed above.
