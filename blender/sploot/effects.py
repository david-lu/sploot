"""
Colour effects over the finished picture, as src/grade.ts: a stack of
adjustments baked into one 33x33x33 lookup table that the last pass applies.
(Surface blur, the one effect that isn't a colour map, is left out.)
"""
import math

import numpy as np

from .brush import DATA

LUT_SIZE = 33


def preset(name):
    return [dict(e) for e in DATA['effectPresets'].get(name, [])]


def preset_names():
    return list(DATA['effectPresets'])


def _luma(c):
    return 0.299 * c[..., 0] + 0.587 * c[..., 1] + 0.114 * c[..., 2]


def _rgb_to_hsl(c):
    r, g, b = c[..., 0], c[..., 1], c[..., 2]
    mx, mn = c.max(axis=-1), c.min(axis=-1)
    l = (mx + mn) / 2
    d = mx - mn
    grey = d <= 0
    ds = np.where(grey, 1, d)
    s = np.where(l > 0.5, d / np.maximum(2 - mx - mn, 1e-12), d / np.maximum(mx + mn, 1e-12))
    h = np.where(mx == r, (g - b) / ds + np.where(g < b, 6, 0), np.where(mx == g, (b - r) / ds + 2, (r - g) / ds + 4))
    return np.where(grey, 0, h * 60), np.where(grey, 0, s), l


def _hsl_to_rgb(h, s, l):
    q = np.where(l < 0.5, l * (1 + s), l + s - l * s)
    p = 2 * l - q

    def f(t):
        t = np.mod(t, 1)
        return np.where(t < 1 / 6, p + (q - p) * 6 * t, np.where(t < 0.5, q, np.where(t < 2 / 3, p + (q - p) * (2 / 3 - t) * 6, p)))

    hh = h / 360
    rgb = np.stack([f(hh + 1 / 3), f(hh), f(hh - 1 / 3)], axis=-1)
    return np.where((s <= 0)[..., None], l[..., None], rgb)


def _hex(s):
    try:
        n = int(str(s).lstrip('#'), 16)
    except ValueError:
        n = 0
    return np.array([(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255])


def _saturate(s, ds):
    """Saturation change, -1 (grey) to 1, as Photoshop's Hue/Saturation."""
    if np.ndim(ds) == 0:
        ds = np.full_like(s, ds)
    up = np.clip(s + (1 - s) * s * ds * 1.5 + s * ds * 0.5, 0, 1)
    return np.where(ds < 0, s * (1 + np.maximum(ds, -1)), up)


def _span_weight(span, h):
    """How much of a Hue / saturation effect a hue gets: 1 inside the span, easing to 0 across its fade."""
    dist = np.mod(np.abs(h - span['center']), 360)
    dist = np.where(dist > 180, 360 - dist, dist)
    w, f = max(span['width'], 0), max(span['fade'], 0)
    ease = 0.5 + 0.5 * np.cos((dist - w) / max(f, 1e-9) * math.pi)
    return np.where(dist <= w, 1, np.where(dist >= w + f, 0, ease))


def sample_curve(points, n=1024):
    """A curve through its points (monotone cubic spline), as n samples over 0-1."""
    p = sorted(([float(a), float(b)] for a, b in points), key=lambda q: q[0])
    out = np.empty(n)
    if not p:
        return np.linspace(0, 1, n)
    if len(p) == 1:
        out.fill(p[0][1])
        return out
    k = len(p)
    d = [(p[i + 1][1] - p[i][1]) / max(p[i + 1][0] - p[i][0], 1e-6) for i in range(k - 1)]
    m = [0.0] * k
    m[0], m[k - 1] = d[0], d[k - 2]
    for i in range(1, k - 1):
        m[i] = 0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2
    for i in range(k - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0
            continue
        a, b = m[i] / d[i], m[i + 1] / d[i]
        s = a * a + b * b
        if s > 9:
            t = 3 / math.sqrt(s)
            m[i], m[i + 1] = t * a * d[i], t * b * d[i]
    seg = 0
    for j in range(n):
        x = j / (n - 1)
        if x <= p[0][0]:
            out[j] = p[0][1]
            continue
        if x >= p[k - 1][0]:
            out[j] = p[k - 1][1]
            continue
        while seg < k - 2 and x > p[seg + 1][0]:
            seg += 1
        h = max(p[seg + 1][0] - p[seg][0], 1e-6)
        t = (x - p[seg][0]) / h
        t2, t3 = t * t, t * t * t
        y = ((2 * t3 - 3 * t2 + 1) * p[seg][1] + (t3 - 2 * t2 + t) * h * m[seg]
             + (-2 * t3 + 3 * t2) * p[seg + 1][1] + (t3 - t2) * h * m[seg + 1])
        out[j] = min(1, max(0, y))
    return out


def _lookup(table, v):
    x = np.clip(v, 0, 1) * (len(table) - 1)
    i = np.minimum(len(table) - 2, np.floor(x).astype(np.int64))
    return table[i] + (table[i + 1] - table[i]) * (x - i)


def _color_grade(e, c):
    light = 2 ** e['exposure']
    warm, tint = 0.25 * e['temperature'], 0.08 * e['tint']
    scales = (light * (1 + warm + tint), light * (1 - 0.2 * e['tint']), light * (1 - warm + tint))

    def balance(v, scale):
        if scale != 1:
            lin = scale * np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)
            v = np.clip(np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.maximum(lin, 0) ** (1 / 2.4) - 0.055), 0, 1)
        return np.clip(v + (v - 0.5) * e['contrast'], 0, 1)

    g = np.stack([balance(c[..., k], scales[k]) for k in range(3)], axis=-1)
    grey = 0.2126 * g[..., 0] + 0.7152 * g[..., 1] + 0.0722 * g[..., 2]
    mix = min(max(e.get('paletteMix') or 0, 0), 1)
    palette = e.get('palette')
    if mix and palette and len(palette) == 5:
        stops = [_hex(h) for h in palette]
        i = np.round(grey * 1024).astype(np.int64)
        for k in range(3):
            ramp = sample_curve([(j / 4, stops[j][k]) for j in range(5)], 1025)
            g[..., k] += mix * (ramp[i] - g[..., k])
        grey = 0.2126 * g[..., 0] + 0.7152 * g[..., 1] + 0.0722 * g[..., 2]
    amount = min(max(e['amount'], 0), 1)
    out = np.empty_like(c)
    for k, key in enumerate('rgb'):
        v = np.clip(g[..., k] + (g[..., k] - grey) * e['saturation'], 0, 1)
        v = np.clip(e['gain'][key] * (v + e['lift'][key] * (1 - v)), 0, 1) ** (1 / max(0.2, e['gamma'][key]))
        out[..., k] = c[..., k] + (v - c[..., k]) * amount
    return out


def _tone_weights(v):
    a, b = 0.25, 0.333
    return (np.clip((v - b) / -a + 0.5, 0, 1),
            np.clip((v - b) / a + 0.5, 0, 1) * np.clip((v + b - 1) / -a + 0.5, 0, 1),
            np.clip((v + b - 1) / a + 0.5, 0, 1))


def apply(e, c):
    """One effect over colours c (..., 3), 0-1."""
    kind = e.get('type')
    if kind == 'colorGrade':
        return _color_grade(e, c)
    if kind == 'exposure':
        return np.clip(c * 2 ** e['exposure'], 0, 1) ** (1 / max(e['gamma'], 0.01))
    if kind == 'brightnessContrast':
        return (c + 0.3 * e['brightness'] - 0.5) * (1 + e['contrast']) + 0.5
    if kind == 'whiteBalance':
        t, n = e['temperature'], e['tint']
        return c * np.array([1 + 0.2 * t + 0.05 * n, 1 + 0.03 * t - 0.15 * n, 1 - 0.2 * t + 0.05 * n])
    if kind == 'vibrance':
        h, s, l = _rgb_to_hsl(c)
        s = np.clip(s * (1 + e['vibrance'] * (1 - s)), 0, 1)
        return _hsl_to_rgb(h, _saturate(s, e['saturation']), l)
    if kind == 'levels':
        v = np.clip((c - e['inBlack']) / max(e['inWhite'] - e['inBlack'], 1e-3), 0, 1) ** (1 / max(e['gamma'], 0.01))
        return e['outBlack'] + v * (e['outWhite'] - e['outBlack'])
    if kind == 'curves':
        every = sample_curve(e['rgb'])
        return np.stack([_lookup(sample_curve(e[key]), _lookup(every, c[..., k])) for k, key in enumerate('rgb')], axis=-1)
    if kind == 'colorBalance':
        before = _luma(c)
        out = np.empty_like(c)
        for k, key in enumerate(('cyanRed', 'magentaGreen', 'yellowBlue')):
            w = _tone_weights(c[..., k])
            out[..., k] = np.clip(c[..., k] + 0.3 * (w[0] * e['shadows'][key] + w[1] * e['midtones'][key] + w[2] * e['highlights'][key]), 0, 1)
        if e.get('preserveLuminosity'):
            out += (before - _luma(out))[..., None]
        return out
    if kind == 'hueSaturation':
        h, s, l = _rgb_to_hsl(c)
        # All colours, or the span's hues (greys have no hue, so they're left out).
        w = np.minimum(1, s * 8) * _span_weight(e['range'], h) if e.get('range') else np.ones_like(h)
        dh, ds, dl = w * e['hue'], w * e['saturation'], w * e['lightness']
        h2 = np.mod(h + dh + 360, 360)
        s2 = np.clip(_saturate(s, ds), 0, 1)
        l2 = np.clip(np.where(dl < 0, l * (1 + np.maximum(dl, -1)), l + (1 - l) * np.minimum(dl, 1)), 0, 1)
        return np.where((w > 0)[..., None], _hsl_to_rgb(h2, s2, l2), c)
    if kind == 'tint':
        k, w, a = _hex(e['black']), _hex(e['white']), min(max(e['amount'], 0), 1)
        return c + (k + (w - k) * _luma(c)[..., None] - c) * a
    if kind == 'posterize':
        n = min(max(round(e['levels']), 2), 32) - 1
        return np.round(c * n) / n
    return c


def is_identity(effects):
    return not any(e.get('enabled', True) is not False and e.get('type') != 'surfaceBlur' for e in effects or [])


def bake_lut(effects, size=LUT_SIZE):
    """The stack as an RGBA float32 table, red fastest (size**3, 4)."""
    axis = np.linspace(0, 1, size)
    b, g, r = np.meshgrid(axis, axis, axis, indexing='ij')
    c = np.stack([r, g, b], axis=-1).reshape(-1, 3)
    for e in effects or []:
        if e.get('enabled', True) is False or e.get('type') == 'surfaceBlur':
            continue
        c = np.clip(apply(e, c), 0, 1)
    out = np.ones((size ** 3, 4), dtype=np.float32)
    out[:, :3] = np.round(c * 255) / 255
    return out
