"""Draws the share image (og.png) and the site icons from the Earth texture.

Needs numpy and Pillow.   Usage: python3 tools/build_icons.py
"""
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
tex = np.asarray(Image.open(os.path.join(root, 'textures/earth-blue-marble.jpg')).convert('RGB'), dtype=np.float32) / 255
TH, TW = tex.shape[:2]


def globe(size, lon0=18.0, lat0=14.0):
    """An orthographic view of the Earth, lit from the upper left, with a soft blue rim. RGBA, size x size."""
    ss = 2  # supersample
    n = size * ss
    y, x = np.mgrid[0:n, 0:n].astype(np.float32)
    r = n * 0.5 * 0.86
    u, v = (x - n / 2 + 0.5) / r, (n / 2 - y - 0.5) / r
    d2 = u * u + v * v
    inside = d2 <= 1
    w = np.sqrt(np.clip(1 - d2, 0, 1))
    la0, lo0 = np.radians(lat0), np.radians(lon0)
    # rotate the view direction: first tilt by latitude, then turn by longitude
    yy = v * np.cos(la0) + w * np.sin(la0)
    zz = -v * np.sin(la0) + w * np.cos(la0)
    lat = np.arcsin(np.clip(yy, -1, 1))
    lon = np.arctan2(u, zz) + lo0
    tx = ((lon / (2 * np.pi) + 0.5) % 1 * TW).astype(int) % TW
    ty = np.clip(((0.5 - lat / np.pi) * TH).astype(int), 0, TH - 1)
    rgb = tex[ty, tx]
    light = np.clip(0.42 + 0.75 * (-0.45 * u + 0.4 * v + 0.8 * w), 0.18, 1.25)[..., None]
    rgb = np.clip(rgb * light * 1.12, 0, 1)
    rim = np.clip((np.sqrt(d2) - 0.86) / 0.14, 0, 1)[..., None] ** 2  # atmosphere at the limb
    rgb = rgb * (1 - 0.55 * rim) + np.array([0.36, 0.62, 1.0]) * 0.55 * rim
    out = np.zeros((n, n, 4), dtype=np.float32)
    out[..., :3] = rgb
    out[..., 3] = inside
    # glow outside the disc
    dist = np.sqrt(d2)
    halo = np.clip(1 - (dist - 1) / 0.16, 0, 1) ** 2.6 * (dist > 1)
    out[..., :3] = np.where(inside[..., None], out[..., :3], np.array([0.36, 0.62, 1.0]))
    out[..., 3] = np.where(inside, 1, halo * 0.85)
    img = Image.fromarray((out * 255).astype(np.uint8), 'RGBA')
    return img.resize((size, size), Image.LANCZOS)


def dart(size, color=(255, 90, 77)):
    """A simple dart, tip at the centre, pointing up-left to down-right into the globe. RGBA, size x size."""
    s = size * 4
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = cy = s / 2
    L = s * 0.36
    ax, ay = 0.72, -0.69  # direction from tip to tail
    px, py = -ay, ax
    tail = (cx + ax * L, cy + ay * L)
    d.line([(cx, cy), (cx + ax * L * 0.3, cy + ay * L * 0.3)], fill=(225, 230, 236, 255), width=max(2, s // 90))       # steel tip
    d.line([(cx + ax * L * 0.3, cy + ay * L * 0.3), (cx + ax * L * 0.62, cy + ay * L * 0.62)], fill=(201, 151, 63, 255), width=max(4, s // 34))  # brass barrel
    d.line([(cx + ax * L * 0.62, cy + ay * L * 0.62), tail], fill=(40, 42, 52, 255), width=max(2, s // 80))            # shaft
    f = L * 0.13
    at = lambda t, side=0.0: (cx + ax * L * t + px * f * side, cy + ay * L * t + py * f * side)
    # flights: a swept shape with a notch at the back, like a real dart's
    d.polygon([at(0.74), at(0.86, 1), at(1.06, 1.05), at(0.99), at(1.06, -1.05), at(0.86, -1)], fill=color + (255,))
    d.line([at(0.74), at(0.99)], fill=(150, 40, 32, 255), width=max(2, s // 140))
    return img.resize((size, size), Image.LANCZOS)


def font(names, size):
    for path, index in names:
        try:
            return ImageFont.truetype(path, size, index=index)
        except OSError:
            continue
    return ImageFont.load_default()


SERIF_ITALIC = [('/System/Library/Fonts/Supplemental/Georgia Italic.ttf', 0), ('/System/Library/Fonts/Palatino.ttc', 1), ('/Library/Fonts/Georgia Italic.ttf', 0)]
SANS = [('/System/Library/Fonts/Avenir Next.ttc', 0), ('/System/Library/Fonts/Helvetica.ttc', 0)]


def background(w, h):
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    t = np.clip(np.hypot((x - w * 0.68) / w, (y - h * 0.48) / h) * 1.55, 0, 1)[..., None]
    rgb = np.array([11, 18, 38]) * (1 - t) + np.array([2, 3, 8]) * t
    img = Image.fromarray(rgb.astype(np.uint8), 'RGB').convert('RGBA')
    rng = np.random.default_rng(7)
    d = ImageDraw.Draw(img)
    for _ in range(170):
        sx, sy, a = rng.uniform(0, w), rng.uniform(0, h), int(rng.uniform(60, 190))
        d.point((sx, sy), fill=(207, 216, 255, a))
    return img


# ── share image, 1200 x 630 ──
W, H = 1200, 630
og = background(W, H)
g = globe(600)
og.alpha_composite(g, (W - 600 + 30, (H - 600) // 2))
og.alpha_composite(dart(440), (W - 300 + 30 - 220 - 20, H // 2 - 220 - 40))
d = ImageDraw.Draw(og)
d.text((70, 150), 'Reborn', font=font(SERIF_ITALIC, 128), fill=(244, 239, 230, 255))
sans = font(SANS, 34)
d.text((76, 318), 'Throw a dart at the globe.', font=sans, fill=(244, 239, 230, 235))
d.text((76, 364), 'Be born where a real baby would.', font=sans, fill=(244, 239, 230, 235))
d.text((76, 470), 'reborn.ieb.app', font=font(SANS, 28), fill=(255, 181, 71, 255))
og.convert('RGB').save(os.path.join(root, 'og.png'), optimize=True)

# ── icons: the globe on the dark background, with a coral landing dot ──
os.makedirs(os.path.join(root, 'icons'), exist_ok=True)


def icon(size, rounded=True):
    big = 512
    img = Image.new('RGBA', (big, big), (5, 7, 15, 255))
    img.alpha_composite(globe(big + 60), (-30, -30))
    d = ImageDraw.Draw(img)
    cx, cy, r = big * 0.6, big * 0.4, big * 0.085
    d.ellipse([cx - r * 1.9, cy - r * 1.9, cx + r * 1.9, cy + r * 1.9], outline=(255, 181, 71, 235), width=int(big * 0.022))
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 90, 77, 255), outline=(26, 11, 6, 255), width=int(big * 0.012))
    if rounded:
        mask = Image.new('L', (big, big), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * 0.22), fill=255)
        img.putalpha(mask)
    return img.resize((size, size), Image.LANCZOS)


icon(32).save(os.path.join(root, 'icons/favicon-32.png'), optimize=True)
icon(192).save(os.path.join(root, 'icons/icon-192.png'), optimize=True)
icon(512).save(os.path.join(root, 'icons/icon-512.png'), optimize=True)
icon(180, rounded=False).convert('RGB').save(os.path.join(root, 'icons/apple-touch-icon.png'), optimize=True)
icon(64).save(os.path.join(root, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48)])
print('wrote og.png, favicon.ico and icons/')
