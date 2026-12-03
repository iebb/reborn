"""Sums the GHS-POP 30-arc-second population raster into a 0.1° grid (3600x1800, north-up, lon -180..180).

Source: GHS_POP_E2025_GLOBE_R2023A_4326_30ss (European Commission JRC), about 480 MB zipped:
https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_POP_GLOBE_R2023A/GHS_POP_E2025_GLOBE_R2023A_4326_30ss/V1-0/GHS_POP_E2025_GLOBE_R2023A_4326_30ss_V1_0.zip

Needs: numpy, tifffile, imagecodecs.   Usage: python3 tools/build_pop_grid.py <ghs.tif> <out.npy>
"""
import sys

import numpy as np
import tifffile

W, H = 3600, 1800
src, out = sys.argv[1:3]
grid = np.zeros(H * W)
with tifffile.TiffFile(src) as tif:
    page = tif.pages[0]
    sx, sy = page.tags['ModelPixelScaleTag'].value[:2]
    tp = page.tags['ModelTiepointTag'].value
    x0, y0 = tp[3] - tp[0] * sx, tp[4] + tp[1] * sy
    cols = np.floor((x0 + (np.arange(page.imagewidth) + 0.5) * sx + 180) / (360 / W)).astype(np.int64) % W
    rows = np.clip(np.floor((90 - (y0 - (np.arange(page.imagelength) + 0.5) * sy)) / (180 / H)).astype(np.int64), 0, H - 1)
    for seg, idx, shape in page.segments():
        a = np.asarray(seg).reshape(shape[-3], shape[-2]) if seg.ndim != 2 else seg
        r0, c0 = idx[-3], idx[-2]
        a = a[: min(a.shape[0], page.imagelength - r0), : min(a.shape[1], page.imagewidth - c0)]
        if not (a > 0).any():
            continue
        a = np.where(np.isfinite(a) & (a > 0), a, 0)
        cell = rows[r0:r0 + a.shape[0], None] * W + cols[None, c0:c0 + a.shape[1]]
        grid += np.bincount(cell.ravel(), weights=a.ravel(), minlength=H * W)
grid = grid.reshape(H, W)
np.save(out, grid)
print(f'world population in grid: {grid.sum():,.0f}; populated cells: {(grid > 0).sum():,}; densest cell: {grid.max():,.0f}')
