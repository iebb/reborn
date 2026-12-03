"""Samples district-level GDP per person (PPP, latest year) onto the app's 0.1° grid.

Source (CC BY 4.0): Kummu et al., "Downscaled gridded global dataset for GDP per capita PPP over 1990-2024",
https://zenodo.org/records/18429133  — file rast_adm2_gdp_perCapita_1990_2024.tif (130 MB, 5 arc-minute, one band per year)

Needs: numpy, tifffile, imagecodecs (and ~1.5 GB of memory).   Usage: python3 tools/build_gdp_grid.py <gdp.tif> <out.npy>
"""
import sys

import numpy as np
import tifffile

W, H = 3600, 1800
src, out = sys.argv[1:3]
a = tifffile.imread(src)            # (rows, cols, years)
latest = np.asarray(a[..., -1], dtype=np.float64)
del a
rows = np.clip(((np.arange(H) + 0.5) * latest.shape[0] / H).astype(int), 0, latest.shape[0] - 1)
cols = np.clip(((np.arange(W) + 0.5) * latest.shape[1] / W).astype(int), 0, latest.shape[1] - 1)
grid = latest[rows][:, cols]
grid[~np.isfinite(grid) | (grid <= 0)] = 0
np.save(out, grid)
v = grid[grid > 0]
print(f'cells with a value: {v.size:,}; range {v.min():,.0f} to {v.max():,.0f}; median {np.median(v):,.0f}')
