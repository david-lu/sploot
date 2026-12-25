"""
Brush settings: the viewer's presets (presets.json, written from its sources
by tools/export-presets.mjs), each brush's settings packed for the shaders
(as src/brushes/packing.ts does) and the brush rules, which pick each splat's
brush (src/rules.ts, here on the CPU: what a rule tests is fixed per splat).
"""
import copy
import json
import math
import os
import re

import numpy as np

MAX_RULES = 8
SLOTS = MAX_RULES + 1

with open(os.path.join(os.path.dirname(__file__), 'presets.json'), encoding='utf-8') as _f:
    DATA = json.load(_f)

HEADS = DATA['brushHeads']
SHAPES = {k: v['style'] for k, v in HEADS.items()}
TEXTURES = DATA['textures']
TEXTURE_MODES = DATA['textureModes']
MASK_MODES = DATA['maskModes']
TIP_KEYS = [t['key'] for t in DATA['tips']]
LAYOUT = DATA['layout']
STYLE_GAUSSIAN = 3
STYLE_NONE = 14

# Every per-brush vec4 the shaders read, in the order they sit in the uniform block.
SLOT_FIELDS = [
    'tip', 'tint', 'jitter', 'paint', 'fromGaussian', 'gaussianShape', 'gaussianJitter', 'gaussianPosition',
    'paintA', 'paintB', 'textureA', 'textureB', 'pattern', 'depthRange',
    'control', 'dabControl', 'pose', 'dab', 'shapeDynamics', 'flip', 'transfer', 'colorDynamics',
    'head', 'finish', 'dual', 'dualDab', 'dualTip',
]


def preset_names():
    return ['default'] + list(DATA['brushPresets'])


def preset(name):
    """A whole brush: the default one with the named look over it."""
    b = copy.deepcopy(DATA['defaultBrush'])
    look = DATA['brushPresets'].get(name)
    if look:
        b.update(copy.deepcopy(look))
    elif name == 'default':
        b['effects'] = copy.deepcopy(DATA['effectPresets']['vivid'])
    return b


def merge(brush, changes):
    """A brush with some settings changed, as the viewer's setBrush: a tip or rules given replace their own whole."""
    out = copy.deepcopy(brush)
    out.update(copy.deepcopy(changes))
    return out


def _clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, float(v)))


def _control(value, steps):
    # Negative codes carry the fade length in dabs.
    if value == 'fade':
        return -max(steps, 1)
    return {'pressure': 1, 'tilt': 2, 'rotation': 3, 'wheel': 4}.get(value, 0)


def _resolve(shape, tip):
    defaults = DATA['pencilTip'] if shape == 'pencil' else DATA['defaultTip']
    t = dict(defaults)
    t.update(tip or {})
    for group, keys in DATA['dynamicsGroups'].items():
        if t.get(group) is False:
            for key in keys:
                if isinstance(t[key], bool) or not isinstance(t[key], (int, float)):
                    t[key] = defaults[key]
                else:
                    t[key] = 1 if key == 'count' else 0
    if not t['textureEnabled'] or t['texture'] == 'custom':
        t['texture'] = 'none'  # (custom texture maps aren't carried over to Blender)
    return t


def _mask(m):
    if isinstance(m, dict) and m.get('mask') in TIP_KEYS:
        return TIP_KEYS.index(m['mask'])
    return -1


def _hex(s):
    m = re.match(r'^#?([0-9a-fA-F]{6})$', s or '')
    if not m:
        return None
    n = int(m.group(1), 16)
    return ((n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)


def active_rules(brush):
    return [r for r in (brush.get('rules') or []) if r.get('brush') in HEADS][:MAX_RULES]


class Tips:
    """Each brush's settings as rows of four (slot 0: the default brush, then the rules in order)."""

    def __init__(self, brush, sample_colour=True):
        rad = math.pi / 180
        rules = active_rules(brush)
        self.rules = rules
        self.shapes = [brush['shape']] + [r['brush'] for r in rules]
        tips = [_resolve(brush['shape'], brush.get('tip'))]
        tips += [_resolve(r['brush'], None if r.get('off') else r.get('tip')) for r in rules]
        self.list = tips
        self.v = {k: np.zeros((SLOTS, 4), dtype=np.float32) for k in SLOT_FIELDS}
        self.detail = np.zeros(SLOTS, dtype=np.float32)
        v = self.v
        for k, t in enumerate(tips):
            shape = self.shapes[k]
            size = _clamp(t['size'], 0.01, 10)
            pose = bool(t['brushPose'])
            tilt_x = _clamp(t['poseTiltX'], -89, 89) * rad if pose else 0.0
            tilt_y = _clamp(t['poseTiltY'], -89, 89) * rad if pose else 0.0
            rotation = t['poseRotation'] if pose else 0.0
            v['tip'][k] = (max(t['width'], 0.01) * size * math.cos(tilt_y),
                           max(t['length'], 0.01) * 1.1 * size * math.cos(tilt_x),
                           (t['angle'] + rotation) * rad, _clamp(t['angleLock']))
            v['pose'][k] = (_clamp(t['posePressure']) if pose and t['overridePressure'] else -1,
                            _clamp(math.hypot(tilt_x, tilt_y) * 2 / math.pi) if pose else 1,
                            _clamp(abs(rotation) / 180) if pose else 1, float(bool(t['colorPerTip'])))
            v['dabControl'][k] = (0 if t['angleControl'] == 'rotation' else _control(t['angleControl'], t['angleSteps']),
                                  _control(t['scatterControl'], t['scatterSteps']),
                                  _control(t['countControl'], t['countSteps']), _clamp(t['poseWheel']) if pose else 1)
            v['control'][k] = (_control(t['sizeControl'], t['sizeSteps']), _control(t['roundnessControl'], t['roundnessSteps']),
                               _control(t['opacityControl'], t['opacitySteps']), _control(t['flowControl'], t['flowSteps']))
            rgb = _hex(t['tint'])
            v['tint'][k] = (*(rgb or (0, 0, 0)), _clamp(t['tintAmount']) if rgb else 0)
            v['jitter'][k] = (max(t['sizeJitter'], 0), max(t['angleJitter'], 0) * rad, max(t['colorJitter'], 0), max(t['bend'], 0))
            v['paint'][k] = (max(t['opacity'], 0), max(t['opacityGamma'], 0.01), t['scatter'], _clamp(t['tintJitter']))
            if shape != 'splat':
                v['fromGaussian'][k] = (_clamp(t['sampleColor']) if sample_colour else 0, _clamp(t['sampleOpacity']),
                                        _clamp(t['sampleColorJitter']) if sample_colour else 0, _clamp(t['sampleOpacityJitter']))
                parts = t.get('sampleShapeParts') or None
                whole = _clamp(t['sampleShape'])

                def amount(part, parts=parts, whole=whole):
                    a = (parts or {}).get(part, {}).get('amount')
                    return _clamp(whole if a is None else a, 0, 2 if part in ('length', 'width') else 1)

                def variation(part, parts=parts, t=t):
                    j = (parts or {}).get(part, {}).get('jitter')
                    return _clamp(t['sampleShapeJitter'] if j is None else j)

                v['gaussianShape'][k] = [amount(p) for p in ('length', 'width', 'angle', 'straightness')]
                v['gaussianJitter'][k] = [variation(p) for p in ('length', 'width', 'angle', 'straightness')]
                v['gaussianPosition'][k] = (amount('position'), variation('position'), float(bool(parts)), 0)
            v['paintA'][k] = (_clamp(t['bristles']), max(t['bristleDensity'], 0.01), _clamp(t['roughness']), _clamp(t['dryness']))
            v['paintB'][k] = (_clamp(t['impasto']), _clamp(t['softness']), _clamp(t['wash']), _clamp(t['rim']))
            self.detail[k] = float(bool(t['detail']))
            texture = TEXTURES.index(t['texture']) if t['texture'] in TEXTURES else 0
            mode = TEXTURE_MODES.index(t['textureMode']) if t['textureMode'] in TEXTURE_MODES else 0
            v['textureA'][k] = (texture, mode, _clamp(t['textureScale'], 0.01, 10), t['textureAngle'] * rad)
            v['textureB'][k] = (_clamp(t['textureDepth']), float(t['textureFrom'] == 'screen'), HEADS[shape].get('cut', 0), -1)
            v['pattern'][k] = (float(bool(t['textureInvert'])), t['textureBrightness'], t['textureContrast'], float(bool(t['textureEachTip'])))
            v['depthRange'][k] = (_clamp(t['textureMinDepth']), _clamp(t['textureDepthJitter']), 1,
                                  _control(t['depthControl'], t['depthSteps']) if t['textureEachTip'] else 0)
            # One dab a splat here: spacing and count (runs of dabs along a stroke) aren't carried over.
            v['dab'][k] = (0, 1, _clamp(t['scatter'], 0, 10) * (-1 if t['bothAxes'] else 1), _clamp(t['countJitter']))
            v['shapeDynamics'][k] = (_clamp(t['roundness'], 0.01), _clamp(t['roundnessJitter']),
                                     _clamp(t['minimumRoundness']), _clamp(t['minimumDiameter']))
            v['flip'][k] = (float(bool(t['flipX'])), float(bool(t['flipY'])), float(bool(t['flipXJitter'])), float(bool(t['flipYJitter'])))
            v['transfer'][k] = (_clamp(t['flow']), _clamp(t['flowJitter']), _clamp(t['opacityJitter']), _clamp(t['minimumOpacity']))
            v['colorDynamics'][k] = (t['hueJitter'] * math.pi, t['saturationJitter'], t['brightnessJitter'], t['purity'])
            head = _mask(t.get('head')) if shape == 'stamp' else -1
            v['head'][k] = (head, _clamp(t['hardness']), 1, 1)
            v['finish'][k] = (float(bool(t['noise'])), float(bool(t['wetEdges'])), float(bool(t['buildUp'])), _clamp(t['minimumFlow']))
            if t['dualBrush']:
                dual_mode = MASK_MODES.index(t['dualMode']) if t['dualMode'] in MASK_MODES else 0
                v['dual'][k] = (SHAPES.get(t['dualShape'], 15), _mask(t.get('dualHead')) if t['dualShape'] == 'stamp' else -1,
                                dual_mode + 3, _clamp(t['dualSize'], 0.01, 5))
                v['dualDab'][k] = (_clamp(t['dualSpacing'], 0, 10), _clamp(round(t['dualCount']), 1, 16),
                                   _clamp(t['dualScatter'], 0, 10) * (-1 if t['dualBothAxes'] else 1), float(bool(t['dualFlip'])))
                v['dualTip'][k] = (t['dualAngle'] * rad, _clamp(t['dualRoundness'], 0.01), _clamp(t['dualHardness']),
                                   HEADS.get(t['dualShape'], {}).get('cut', 0))
        self.sample = sample_colour and any(t['sampleColor'] > 0 or t['sampleColorJitter'] > 0 for t in tips)


# What conditions test, and bounds that mean "no condition" (hue's are far out of range).
QUANTITIES = ('ratio', 'opacity', 'rank', 'hue', 'saturation', 'brightness', 'lightness')
OPEN = {'ratio': (-1, 1e9), 'opacity': (-1, 1e9), 'rank': (-1, 1e9), 'hue': (-1e9, 1e9),
        'saturation': (-1, 1e9), 'brightness': (-1, 1e9), 'lightness': (-1, 1e9)}
EPS = 1e-4


def rule_boxes(rules):
    """Every rule's `or` groups, in order, as open intervals on each quantity."""
    boxes = []
    for k, r in enumerate(rules):
        if r.get('off'):
            continue
        groups = [[]]
        for i, c in enumerate(r.get('when') or []):
            if c.get('or') and i > 0:
                groups.append([])
            groups[-1].append(c)
        for g in groups:
            box = {q: list(OPEN[q]) for q in QUANTITIES}
            box['rule'] = k
            for c in g:
                if c.get('on') == 'color':
                    for ch in ('hue', 'saturation', 'brightness', 'lightness', 'opacity'):
                        rng = c.get(ch)
                        if not rng or rng.get('off') or rng.get('min') is None or rng.get('max') is None:
                            continue
                        # Ends included (the tests are strict).
                        if ch == 'hue':
                            box['hue'] = [rng['min'] - EPS, rng['max'] + EPS]
                        else:
                            box[ch] = [max(box[ch][0], rng['min'] - EPS), min(box[ch][1], rng['max'] + EPS)]
                    continue
                on, value = c.get('on'), c.get('value')
                if on not in box or not isinstance(value, (int, float)) or not math.isfinite(value):
                    continue
                if c.get('op') == '>':
                    box[on][0] = max(box[on][0], value)
                else:
                    box[on][1] = min(box[on][1], value)
            if len(boxes) < 16:
                boxes.append(box)
    return boxes


def elongations(scales):
    """Largest / middle axis: needles high, discs and balls about 1."""
    s = np.sort(np.abs(scales), axis=1)
    return np.clip(s[:, 2] / np.maximum(s[:, 1], 1e-12), 1, 1000).astype(np.float32)


def elongation_ranks(elong):
    """Each splat's elongation as a 0-1 quantile of the scene's, from a log histogram."""
    bins = 4096
    b = np.minimum(bins - 1, np.floor(np.log(elong) / math.log(1000) * bins).astype(np.int64))
    hist = np.bincount(b, minlength=bins)
    cdf = (np.cumsum(hist) - hist * 0.5) / max(len(elong), 1)
    return cdf[b].astype(np.float32)


def pick_brushes(tips, colors, elong, rank):
    """
    Each splat's brush: the first rule one of whose groups holds, else the
    default. Returns the style and the tip slot per splat, and the share of
    the splats each slot paints.
    """
    n = len(colors)
    style = np.full(n, SHAPES[tips.shapes[0]], dtype=np.uint8)
    slot = np.zeros(n, dtype=np.uint8)
    boxes = rule_boxes(tips.rules)
    if boxes and tips.shapes[0] != 'splat':
        c = colors[:, :3].astype(np.float32) / 255
        opacity = colors[:, 3].astype(np.float32) / 255
        mx, mn = c.max(axis=1), c.min(axis=1)
        d = mx - mn
        safe = np.where(d > 0, d, 1)
        r, g, b = c[:, 0], c[:, 1], c[:, 2]
        hue = np.where(mx == r, np.mod((g - b) / safe + 6, 6), np.where(mx == g, (b - r) / safe + 2, (r - g) / safe + 4)) * 60
        hue = np.where(d > 1 / 255, hue, -1)
        q = {'ratio': elong, 'opacity': opacity, 'rank': rank, 'hue': hue,
             'saturation': np.where(mx > 0, d / np.where(mx > 0, mx, 1), 0), 'brightness': mx,
             'lightness': 0.2126 * r + 0.7152 * g + 0.0722 * b}
        todo = np.ones(n, dtype=bool)
        for box in boxes:
            hit = todo.copy()
            for name in QUANTITIES:
                lo, hi = box[name]
                if (lo, hi) == OPEN[name]:
                    continue
                if name == 'hue':
                    inside = (hue > lo) & (hue < hi) if lo <= hi else (hue > lo) | (hue < hi)
                    hit &= (hue >= 0) & inside
                else:
                    hit &= (q[name] > lo) & (q[name] < hi)
            k = box['rule']
            style[hit] = SHAPES[tips.rules[k]['brush']]
            slot[hit] = k + 1
            todo &= ~hit
    shares = np.bincount(slot, minlength=SLOTS)[:SLOTS] / max(n, 1)
    return style, slot, shares
